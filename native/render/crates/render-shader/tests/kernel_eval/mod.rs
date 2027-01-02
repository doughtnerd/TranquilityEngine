//! Runs a function of a kernel's WGSL in a test, with naga's constant evaluator doing its arithmetic (task K27).
//!
//! [`Evaluator`] takes a module's text and the words of the buffers it reads, and answers what a function returns for
//! its arguments. What runs is naga's own reading of the text: the statements of the function (its branches, loops,
//! variables and calls) are followed here, and **every operator and built-in is given to naga's `ConstantEvaluator`**,
//! so nothing here knows what `dot`, `max` or a matrix product is. A value it cannot compute stops the test, with the
//! expression.
//!
//! What this module adds, because the evaluator refuses it: reading and writing memory (a buffer's words by the type's
//! own layout, `arrayLength`, a local variable), `bitcast` (the same bits as another type), `unpack4x8unorm` (a
//! byte over 255) and `unpack2x16unorm` (a half over 65,535), the packing and unpacking of half floats and of signed
//! bytes and halves (`pack2x16float`, `pack4x8snorm`, `pack2x16snorm`), `mix`, `smoothstep` and `distance` (as WGSL
//! defines each), and `atomicAdd`, `atomicAnd` and `atomicOr` (one thread runs here: the old value, and the new one stored). A fragment's two more: a texture read is answered by a function the test gives
//! ([`Evaluator::textures`]), and a screen derivative is a fixed fraction of the value ([`SLOPE`]): one pixel has no
//! neighbour, and what a test of a fragment asks is whether two texts read the same things and compute the same.
//! A kernel's one more: what it stores in a texture is kept for the test ([`Evaluator::stored`]).
//! What neither does: an atomic's other functions (a plain `atomicLoad` and `atomicStore` are memory), a barrier, a `switch`, a `discard` that is reached; and naga's evaluator refuses a
//! result that is infinite or not a number, and `normalize` of a zero vector.
//!
//! [`cases`] reads the files `render-core/tests/kernel_vectors.rs` writes: inputs, and what the CPU twin answers.

#![allow(dead_code)]

use std::collections::HashMap;
use std::rc::Rc;

use naga::proc::{ConstantEvaluator, ExpressionKindTracker, Layouter, TypeResolution};
use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::{
    ArraySize, AtomicFunction, BinaryOperator, Block, DerivativeAxis, Expression, Function, GlobalVariable, Handle, ImageClass,
    ImageDimension, ImageQuery, Literal, LocalVariable, MathFunction, Module, SampleLevel, Scalar, ScalarKind, Span, Statement, Type, TypeInner,
    VectorSize,
};

/// A screen derivative, as a fraction of the value it is of, a component each: across, and down. (Not one fraction a
/// direction: the two derivatives of a position would be parallel, and a surface would have no normal.)
pub const SLOPE: [[f32; 4]; 2] = [
    [0.03125, 0.0078125, -0.015625, 0.0625],
    [-0.015625, 0.046875, 0.0234375, 0.03125],
];

/// One read of a texture: the variable's group and binding, and what the text asked for.
#[derive(Clone, Debug)]
pub struct Read {
    pub group: u32,
    pub binding: u32,
    /// The coordinates' words: floats of a sample, integers of a load.
    pub at: Vec<u32>,
    pub layer: Option<u32>,
    /// The level's word, where the text states one: a float of a sample, an integer of a load.
    pub level: Option<u32>,
    /// The depth compared, a float's word.
    pub compared: Option<u32>,
}

/// What a texture answers: the words of its four channels, a depth's or a comparison's in the first.
type Texels = Rc<dyn Fn(&Read) -> [u32; 4]>;

/// The size of level 0 of a texture, by its group and binding.
type Sizes = Rc<dyn Fn(u32, u32) -> [u32; 2]>;
/// The size of level 0 of a 3D texture, as [`Sizes`].
type VolumeSizes = Rc<dyn Fn(u32, u32) -> [u32; 3]>;

/// What a variable holds.
#[derive(Clone, Debug)]
enum Value {
    Scalar(Literal),
    /// A vector's components, a matrix's columns, an array's elements or a struct's members, of the type.
    Composite(Handle<Type>, Vec<Value>),
}

#[derive(Clone, Copy, Debug)]
enum Root {
    Buffer(Handle<GlobalVariable>),
    /// A local variable of the call at this depth.
    Local(usize, Handle<LocalVariable>),
}

/// Where a pointer points: a variable, and the members and elements in it.
#[derive(Clone, Debug)]
struct Place {
    root: Root,
    path: Vec<u32>,
}

/// What an expression of a function is while it runs: a value (an evaluated expression of the module) or a pointer.
#[derive(Clone, Debug)]
enum Slot {
    Value(Handle<Expression>),
    Place(Place),
}

type Slots = HashMap<Handle<Expression>, Slot>;

struct Call<'a> {
    function: &'a Function,
    arguments: Vec<Slot>,
    depth: usize,
    slots: Slots,
}

enum Flow {
    Next,
    Break,
    Continue,
    Return(Option<Handle<Expression>>),
}

pub struct Evaluator {
    /// The module as read: the functions that are followed.
    source: Rc<Module>,
    /// The same module, whose constant expressions naga's evaluator adds to.
    module: Module,
    tracker: ExpressionKindTracker,
    layouter: Layouter,
    buffers: HashMap<Handle<GlobalVariable>, Vec<u32>>,
    texels: Option<Texels>,
    sizes: Option<Sizes>,
    volume_sizes: Option<VolumeSizes>,
    stored: Vec<([u32; 3], [u32; 4])>,
    locals: Vec<HashMap<Handle<LocalVariable>, Value>>,
}

fn components(size: VectorSize) -> usize {
    size as usize
}

fn literal(scalar: Scalar, word: u32) -> Literal {
    match (scalar.kind, scalar.width) {
        (ScalarKind::Float, 4) => Literal::F32(f32::from_bits(word)),
        (ScalarKind::Uint, 4) => Literal::U32(word),
        (ScalarKind::Sint, 4) => Literal::I32(word as i32),
        (ScalarKind::Bool, _) => Literal::Bool(word != 0),
        _ => panic!("a scalar no kernel uses: {scalar:?}"),
    }
}

/// A scalar's 32 bits; a bool's are 1 or 0.
pub fn word(value: Literal) -> u32 {
    match value {
        Literal::F32(v) => v.to_bits(),
        Literal::U32(v) => v,
        Literal::I32(v) => v as u32,
        Literal::Bool(v) => u32::from(v),
        other => panic!("a scalar no kernel uses: {other:?}"),
    }
}

/// The number a half float's bits hold.
pub fn of_half(bits: u16) -> f32 {
    let (exponent, fraction) = (i32::from(bits >> 10 & 31), f32::from(bits & 1023));
    let size = match exponent {
        0 => fraction * 2f32.powi(-24),
        31 => panic!("a half float that is infinite or no number"),
        _ => (1.0 + fraction / 1024.0) * 2f32.powi(exponent - 15),
    };
    if bits >> 15 == 1 { -size } else { size }
}

/// The half float nearest `v`, whose size is under 65,520.
pub fn to_half(v: f32) -> u16 {
    let (size, sign) = (v.abs(), u16::from(v.is_sign_negative()) << 15);
    assert!(size < 65520.0, "{v} as a half float");
    if size < 2f32.powi(-14) {
        return sign | (size * 2f32.powi(24)).round_ties_even() as u16;
    }
    let exponent = (size.to_bits() >> 23) as i32 - 127;
    let fraction = ((size / 2f32.powi(exponent) - 1.0) * 1024.0).round_ties_even() as u16;
    sign | ((((exponent + 15) as u16) << 10) + fraction)
}

impl Evaluator {
    /// The module of `text` (composed: no directive left in it), which naga reads and validates.
    pub fn new(text: &str) -> Self {
        let module = naga::front::wgsl::parse_str(text).unwrap_or_else(|e| panic!("{}", e.emit_to_string(text)));
        if let Err(e) = Validator::new(ValidationFlags::all(), Capabilities::all()).validate(&module) {
            panic!("{}", e.emit_to_string(text));
        }
        Self::of(Rc::new(module))
    }

    /// The same module afresh, with no buffer bound: every value a call made is kept until its evaluator goes.
    pub fn again(&self) -> Self {
        Self::of(Rc::clone(&self.source))
    }

    /// The module `source`, with no buffer bound.
    fn of(source: Rc<Module>) -> Self {
        let mut layouter = Layouter::default();
        layouter.update(source.to_ctx()).expect("the types' layout");
        Self {
            module: (*source).clone(),
            tracker: ExpressionKindTracker::from_arena(&source.global_expressions),
            layouter,
            source,
            buffers: HashMap::new(),
            texels: None,
            sizes: None,
            volume_sizes: None,
            stored: Vec::new(),
            locals: Vec::new(),
        }
    }

    fn variable(&self, name: &str) -> Handle<GlobalVariable> {
        let mut named = self.source.global_variables.iter();
        named.find(|(_, v)| v.name.as_deref() == Some(name)).unwrap_or_else(|| panic!("no variable {name}")).0
    }

    /// Gives the module's variable `name` its words. A block must have the words its struct has, and an array whole
    /// elements: a record that grew on one side is found here.
    pub fn bind(&mut self, name: &str, words: Vec<u32>) {
        let variable = self.variable(name);
        let ty = self.source.global_variables[variable].ty;
        let bytes = self.layouter[ty].size;
        match self.module.types[ty].inner {
            TypeInner::Array { size: ArraySize::Dynamic, stride, .. } => {
                assert_eq!(words.len() as u32 * 4 % stride, 0, "{name}: whole elements of {stride} bytes");
            }
            // a struct that ends in a runtime-sized array: its head, and whole elements
            TypeInner::Struct { ref members, .. }
                if members.last().is_some_and(|last| matches!(self.module.types[last.ty].inner, TypeInner::Array { size: ArraySize::Dynamic, .. })) =>
            {
                let last = members.last().expect("a member");
                let TypeInner::Array { stride, .. } = self.module.types[last.ty].inner else { unreachable!() };
                let held = words.len() as u32 * 4;
                assert!(held >= last.offset && (held - last.offset) % stride == 0, "{name}: whole elements of {stride} bytes");
            }
            _ => assert_eq!(words.len() as u32 * 4, bytes, "{name}: the struct's bytes"),
        }
        self.buffers.insert(variable, words);
    }

    /// Answers every texture read from now on with `texels`.
    pub fn textures(&mut self, texels: impl Fn(&Read) -> [u32; 4] + 'static) {
        self.texels = Some(Rc::new(texels));
    }

    /// Answers every `textureDimensions` of a 2D texture's level 0 from now on with `sizes`, asked by group and binding.
    pub fn texture_sizes(&mut self, sizes: impl Fn(u32, u32) -> [u32; 2] + 'static) {
        self.sizes = Some(Rc::new(sizes));
    }

    /// As [`Self::texture_sizes`], of a 3D texture.
    pub fn volume_sizes(&mut self, sizes: impl Fn(u32, u32) -> [u32; 3] + 'static) {
        self.volume_sizes = Some(Rc::new(sizes));
    }

    /// What the calls since the last asking stored in a storage texture, in their order: each texel (0 deep in a 2D one),
    /// and the words of the value the text gave (the texture's format is not taken into account).
    pub fn stored(&mut self) -> Vec<([u32; 3], [u32; 4])> {
        std::mem::take(&mut self.stored)
    }

    /// The words the module's variable `name` takes ([`Self::bind`]); none when it declares no such variable.
    pub fn words_of(&self, name: &str) -> Option<usize> {
        let mut named = self.source.global_variables.iter();
        let (_, variable) = named.find(|(_, v)| v.name.as_deref() == Some(name))?;
        Some(self.layouter[variable.ty].size as usize / 4)
    }

    /// The parameters of the entry point `name` in [`Self::call`]'s order, a struct's members each on its own: the
    /// name and its scalars.
    pub fn parameters(&self, name: &str) -> Vec<(String, usize)> {
        let entry = self.source.entry_points.iter().find(|entry| entry.name == name);
        let entry = entry.unwrap_or_else(|| panic!("no entry point {name}"));
        let mut out = Vec::new();
        for argument in &entry.function.arguments {
            let mut add = |name: &Option<String>, ty: Handle<Type>| {
                let scalars = match self.source.types[ty].inner {
                    TypeInner::Scalar(_) => 1,
                    TypeInner::Vector { size, .. } => components(size),
                    ref other => panic!("a parameter of {other:?}"),
                };
                out.push((name.clone().unwrap_or_default(), scalars));
            };
            match self.source.types[argument.ty].inner {
                TypeInner::Struct { ref members, .. } => members.iter().for_each(|m| add(&m.name, m.ty)),
                _ => add(&argument.name, argument.ty),
            }
        }
        out
    }

    /// What the variable `name` holds after the calls so far: an array of scalars, of atomics, or of vectors with no gap, by its
    /// scalars; of structs, by its words.
    pub fn held(&self, name: &str) -> Vec<Literal> {
        let variable = self.variable(name);
        let TypeInner::Array { base, .. } = self.module.types[self.source.global_variables[variable].ty].inner else {
            panic!("{name} is no array");
        };
        let scalar = match self.module.types[base].inner {
            TypeInner::Scalar(scalar) | TypeInner::Atomic(scalar) | TypeInner::Vector { scalar, .. } => scalar,
            TypeInner::Struct { .. } => Scalar::U32,
            ref other => panic!("{name}: elements of {other:?}"),
        };
        self.buffers[&variable].iter().map(|&word| literal(scalar, word)).collect()
    }

    /// Runs the function or entry point `name`. `arguments` are the words of its parameters' scalars, one after
    /// another; the answer is its result's scalars, the same way (none for a function that returns nothing).
    pub fn call(&mut self, name: &str, arguments: &[u32]) -> Vec<Literal> {
        let source = Rc::clone(&self.source);
        let named = source.functions.iter().map(|(_, f)| f).find(|f| f.name.as_deref() == Some(name));
        let entry = || source.entry_points.iter().find(|e| e.name == name).map(|e| &e.function);
        let function = named.or_else(entry).unwrap_or_else(|| panic!("no function {name}"));
        let mut words = arguments.iter().copied();
        let slots = function
            .arguments
            .iter()
            .map(|argument| {
                let value = self.of_words(argument.ty, &mut words);
                Slot::Value(self.expression_of(&value))
            })
            .collect();
        assert_eq!(words.next(), None, "{name}: more words than its parameters have");
        match self.run(&source, function, slots) {
            Some(result) => {
                let mut out = Vec::new();
                leaves(&self.value_of(result), &mut out);
                out
            }
            None => Vec::new(),
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Values: an evaluated expression of the module, as a tree and back.

    /// `expression`, whose operands are evaluated, by naga's evaluator.
    fn evaluate(&mut self, expression: Expression) -> Handle<Expression> {
        ConstantEvaluator::for_wgsl_module(&mut self.module, &mut self.tracker, &mut self.layouter, false)
            .try_eval_and_append(expression.clone(), Span::UNDEFINED)
            .unwrap_or_else(|error| panic!("naga does not evaluate {expression:?}: {error}"))
    }

    fn vector_type(&mut self, size: VectorSize, scalar: Scalar) -> Handle<Type> {
        let inner = TypeInner::Vector { size, scalar };
        self.module.types.insert(Type { name: None, inner }, Span::UNDEFINED)
    }

    fn expression_of(&mut self, value: &Value) -> Handle<Expression> {
        match value {
            Value::Scalar(literal) => self.evaluate(Expression::Literal(*literal)),
            Value::Composite(ty, parts) => {
                let components = parts.iter().map(|part| self.expression_of(part)).collect();
                self.evaluate(Expression::Compose { ty: *ty, components })
            }
        }
    }

    fn value_of(&mut self, expression: Handle<Expression>) -> Value {
        match self.module.global_expressions[expression].clone() {
            Expression::Literal(literal) => Value::Scalar(literal),
            Expression::ZeroValue(ty) => self.of_words(ty, &mut std::iter::repeat(0)),
            Expression::Splat { size, value } => {
                let Value::Scalar(literal) = self.value_of(value) else {
                    panic!("a splat of a vector");
                };
                let ty = self.vector_type(size, literal.scalar());
                Value::Composite(ty, vec![Value::Scalar(literal); components(size)])
            }
            Expression::Compose { ty, components } => {
                let parts: Vec<Value> = components.into_iter().map(|part| self.value_of(part)).collect();
                let vector = matches!(self.module.types[ty].inner, TypeInner::Vector { .. });
                // a vector may be made of vectors
                let flat = parts.into_iter().flat_map(|part| match part {
                    Value::Composite(_, inner) if vector => inner,
                    whole => vec![whole],
                });
                Value::Composite(ty, flat.collect())
            }
            other => panic!("not a value: {other:?}"),
        }
    }

    /// A value of type `ty` whose scalars are `words`, one after another.
    fn of_words(&mut self, ty: Handle<Type>, words: &mut dyn Iterator<Item = u32>) -> Value {
        let mut scalar = |scalar| Value::Scalar(literal(scalar, words.next().expect("a word a scalar")));
        match self.module.types[ty].inner.clone() {
            // an atomic read or written whole (`atomicLoad`, `atomicStore`) is its scalar: one thread runs here
            TypeInner::Scalar(of) | TypeInner::Atomic(of) => scalar(of),
            TypeInner::Vector { size, scalar: of } => {
                Value::Composite(ty, (0..components(size)).map(|_| scalar(of)).collect())
            }
            TypeInner::Matrix { columns, rows, scalar: of } => {
                let column = self.vector_type(rows, of);
                Value::Composite(ty, (0..components(columns)).map(|_| self.of_words(column, words)).collect())
            }
            TypeInner::Array { base, size: ArraySize::Constant(count), .. } => {
                Value::Composite(ty, (0..count.get()).map(|_| self.of_words(base, words)).collect())
            }
            TypeInner::Struct { members, .. } => {
                Value::Composite(ty, members.iter().map(|member| self.of_words(member.ty, words)).collect())
            }
            other => panic!("not a value's type: {other:?}"),
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Memory.

    /// The type of part `index` of a `ty`, and its byte within it.
    fn part(&self, ty: &TypeResolution, index: u32) -> (TypeResolution, u32) {
        match *ty.inner_with(&self.module.types) {
            TypeInner::Struct { ref members, .. } => {
                let member = &members[index as usize];
                (TypeResolution::Handle(member.ty), member.offset)
            }
            TypeInner::Array { base, stride, .. } => (TypeResolution::Handle(base), index * stride),
            TypeInner::Vector { scalar, .. } => (TypeResolution::Value(TypeInner::Scalar(scalar)), index * 4),
            TypeInner::Matrix { rows, scalar, .. } => {
                let stride = if rows == VectorSize::Bi { 8 } else { 16 };
                (TypeResolution::Value(TypeInner::Vector { size: rows, scalar }), index * stride)
            }
            ref other => panic!("no part {index} of {other:?}"),
        }
    }

    /// The type a place in the buffer `variable` has, and its first byte.
    fn located(&self, variable: Handle<GlobalVariable>, path: &[u32]) -> (TypeResolution, u32) {
        let mut ty = TypeResolution::Handle(self.source.global_variables[variable].ty);
        let mut at = 0;
        for &index in path {
            let (part, offset) = self.part(&ty, index);
            ty = part;
            at += offset;
        }
        (ty, at)
    }

    /// The parts of a `ty` that hold others; none for a scalar.
    fn parts(&self, ty: &TypeResolution) -> u32 {
        match *ty.inner_with(&self.module.types) {
            TypeInner::Struct { ref members, .. } => members.len() as u32,
            TypeInner::Array { size: ArraySize::Constant(count), .. } => count.get(),
            TypeInner::Vector { size, .. } => components(size) as u32,
            TypeInner::Matrix { columns, .. } => components(columns) as u32,
            TypeInner::Scalar(_) | TypeInner::Atomic(_) => 0,
            ref other => panic!("not read or written whole: {other:?}"),
        }
    }

    /// The words of the scalars of a `ty` at byte `at` of a buffer, in the order of [`Self::of_words`].
    fn scalar_words(&self, ty: &TypeResolution, at: u32, out: &mut Vec<usize>) {
        match self.parts(ty) {
            0 => out.push(at as usize / 4),
            parts => {
                for index in 0..parts {
                    let (part, offset) = self.part(ty, index);
                    self.scalar_words(&part, at + offset, out);
                }
            }
        }
    }

    fn buffer_words(&self, variable: Handle<GlobalVariable>) -> &Vec<u32> {
        let name = &self.source.global_variables[variable].name;
        self.buffers.get(&variable).unwrap_or_else(|| panic!("the test gives no words for {name:?}"))
    }

    fn load(&mut self, place: &Place) -> Handle<Expression> {
        let value = match place.root {
            Root::Local(depth, variable) => {
                let mut value = &self.locals[depth][&variable];
                for &index in &place.path {
                    let Value::Composite(_, parts) = value else {
                        panic!("a part of a scalar");
                    };
                    value = &parts[index as usize];
                }
                value.clone()
            }
            Root::Buffer(variable) => {
                let (ty, at) = self.located(variable, &place.path);
                let mut scalars = Vec::new();
                self.scalar_words(&ty, at, &mut scalars);
                let words = self.buffer_words(variable);
                let read: Vec<u32> = scalars
                    .iter()
                    .map(|&at| *words.get(at).unwrap_or_else(|| panic!("{place:?} is past the buffer's end")))
                    .collect();
                let inner = ty.inner_with(&self.module.types).clone();
                let ty = match ty {
                    TypeResolution::Handle(ty) => ty,
                    TypeResolution::Value(_) => {
                        self.module.types.insert(Type { name: None, inner }, Span::UNDEFINED)
                    }
                };
                self.of_words(ty, &mut read.into_iter())
            }
        };
        self.expression_of(&value)
    }

    fn store(&mut self, place: &Place, value: Handle<Expression>) {
        let value = self.value_of(value);
        match place.root {
            Root::Local(depth, variable) => {
                let mut to = self.locals[depth].get_mut(&variable).expect("a local variable");
                for &index in &place.path {
                    let Value::Composite(_, parts) = to else {
                        panic!("a part of a scalar");
                    };
                    to = &mut parts[index as usize];
                }
                *to = value;
            }
            Root::Buffer(variable) => {
                let (ty, at) = self.located(variable, &place.path);
                let mut scalars = Vec::new();
                self.scalar_words(&ty, at, &mut scalars);
                let mut values = Vec::new();
                leaves(&value, &mut values);
                assert_eq!(scalars.len(), values.len(), "{place:?}");
                let words = self.buffers.get_mut(&variable).expect("a buffer the test gives");
                for (at, value) in scalars.into_iter().zip(values) {
                    words[at] = word(value);
                }
            }
        }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // The functions' statements and expressions.

    fn run(&mut self, source: &Module, function: &Function, arguments: Vec<Slot>) -> Option<Handle<Expression>> {
        let depth = self.locals.len();
        self.locals.push(HashMap::new());
        let mut call = Call { function, arguments, depth, slots: Slots::new() };
        for (variable, local) in function.local_variables.iter() {
            let value = match local.init {
                Some(init) => {
                    let init = self.value(&mut call, init);
                    self.value_of(init)
                }
                None => self.of_words(local.ty, &mut std::iter::repeat(0)),
            };
            self.locals[depth].insert(variable, value);
        }
        let flow = self.block(source, &mut call, &function.body);
        self.locals.pop();
        match flow {
            Flow::Return(value) => value,
            _ => None,
        }
    }

    fn block(&mut self, source: &Module, call: &mut Call<'_>, block: &Block) -> Flow {
        for statement in block.iter() {
            let flow = match statement {
                Statement::Emit(range) => {
                    for expression in range.clone() {
                        let slot = self.expression(call, expression);
                        call.slots.insert(expression, slot);
                    }
                    Flow::Next
                }
                Statement::Block(inner) => self.block(source, call, inner),
                Statement::If { condition, accept, reject } => {
                    let taken = if self.condition(call, *condition) { accept } else { reject };
                    self.block(source, call, taken)
                }
                Statement::Switch { selector, cases } => {
                    let chosen = self.word_at(call, *selector);
                    let is = |case: &naga::SwitchCase| match case.value {
                        naga::SwitchValue::I32(value) => value as u32 == chosen,
                        naga::SwitchValue::U32(value) => value == chosen,
                        naga::SwitchValue::Default => false,
                    };
                    let default = |case: &naga::SwitchCase| case.value == naga::SwitchValue::Default;
                    let first = cases.iter().position(is).or_else(|| cases.iter().position(default)).unwrap();
                    let mut flow = Flow::Next;
                    for case in &cases[first..] {
                        flow = self.block(source, call, &case.body);
                        if !matches!(flow, Flow::Next) || !case.fall_through {
                            break;
                        }
                    }
                    // (a `break` in a case leaves the switch alone)
                    if matches!(flow, Flow::Break) { Flow::Next } else { flow }
                }
                Statement::Loop { body, continuing, break_if } => loop {
                    match self.block(source, call, body) {
                        Flow::Break => break Flow::Next,
                        Flow::Return(value) => break Flow::Return(value),
                        Flow::Next | Flow::Continue => {}
                    }
                    self.block(source, call, continuing);
                    if break_if.is_some_and(|condition| self.condition(call, condition)) {
                        break Flow::Next;
                    }
                },
                Statement::Break => Flow::Break,
                Statement::Continue => Flow::Continue,
                Statement::Return { value } => Flow::Return(value.map(|value| self.value(call, value))),
                Statement::Store { pointer, value } => {
                    let place = self.place(call, *pointer);
                    let value = self.value(call, *value);
                    self.store(&place, value);
                    Flow::Next
                }
                Statement::Atomic { pointer, fun, value, result } => {
                    let place = self.place(call, *pointer);
                    let held = self.load(&place);
                    let operand = self.value(call, *value);
                    let op = match fun {
                        AtomicFunction::Add => BinaryOperator::Add,
                        AtomicFunction::And => BinaryOperator::And,
                        AtomicFunction::InclusiveOr => BinaryOperator::InclusiveOr,
                        other => panic!("an atomic that is not run here: {other:?}"),
                    };
                    let after = self.evaluate(Expression::Binary { op, left: held, right: operand });
                    self.store(&place, after);
                    if let Some(result) = result {
                        call.slots.insert(*result, Slot::Value(held));
                    }
                    Flow::Next
                }
                Statement::ImageStore { coordinate, array_index: None, value, .. } => {
                    let [mut at, value] = [*coordinate, *value].map(|of| {
                        let value = self.value(call, of);
                        let mut scalars = Vec::new();
                        leaves(&self.value_of(value), &mut scalars);
                        scalars.into_iter().map(word).collect::<Vec<_>>()
                    });
                    at.resize(3, 0);
                    let at = at.try_into().expect("a texel");
                    self.stored.push((at, value.try_into().expect("four channels")));
                    Flow::Next
                }
                Statement::Call { function, arguments, result } => {
                    let arguments = arguments.iter().map(|&argument| self.slot(call, argument)).collect();
                    let answer = self.run(source, &source.functions[*function], arguments);
                    if let Some(result) = result {
                        call.slots.insert(*result, Slot::Value(answer.expect("a returned value")));
                    }
                    Flow::Next
                }
                other => panic!("a statement that is not run here: {other:?}"),
            };
            if !matches!(flow, Flow::Next) {
                return flow;
            }
        }
        Flow::Next
    }

    /// What `expression` is: what its `Emit` or its call made it, or itself where it needs none (a literal, a
    /// constant, a variable, a parameter).
    fn slot(&mut self, call: &mut Call<'_>, expression: Handle<Expression>) -> Slot {
        match call.slots.get(&expression) {
            Some(slot) => slot.clone(),
            None => self.expression(call, expression),
        }
    }

    fn value(&mut self, call: &mut Call<'_>, expression: Handle<Expression>) -> Handle<Expression> {
        match self.slot(call, expression) {
            Slot::Value(value) => value,
            Slot::Place(place) => panic!("a pointer where a value is read: {place:?}"),
        }
    }

    fn place(&mut self, call: &mut Call<'_>, expression: Handle<Expression>) -> Place {
        match self.slot(call, expression) {
            Slot::Place(place) => place,
            Slot::Value(_) => panic!("a value where a pointer is read"),
        }
    }

    fn condition(&mut self, call: &mut Call<'_>, expression: Handle<Expression>) -> bool {
        let value = self.value(call, expression);
        match self.value_of(value) {
            Value::Scalar(Literal::Bool(value)) => value,
            other => panic!("a condition that is no bool: {other:?}"),
        }
    }

    /// The scalar an index or a word is.
    fn scalar(&mut self, value: Handle<Expression>) -> u32 {
        match self.value_of(value) {
            Value::Scalar(literal) => word(literal),
            other => panic!("not a scalar: {other:?}"),
        }
    }

    /// The word of a scalar expression of the function.
    fn word_at(&mut self, call: &mut Call<'_>, expression: Handle<Expression>) -> u32 {
        let value = self.value(call, expression);
        self.scalar(value)
    }

    /// What the test's textures answer a read with, as the type the image's reads have.
    fn texel(
        &mut self,
        call: &mut Call<'_>,
        image: Handle<Expression>,
        coordinate: Handle<Expression>,
        layer: Option<Handle<Expression>>,
        level: Option<u32>,
        compared: Option<Handle<Expression>>,
    ) -> Slot {
        let place = self.place(call, image);
        let Root::Buffer(variable) = place.root else {
            panic!("a local texture");
        };
        let ty = self.source.global_variables[variable].ty;
        let TypeInner::Image { class, .. } = self.source.types[ty].inner else {
            panic!("a texture that is no image");
        };
        let bound = self.source.global_variables[variable].binding.expect("a bound texture");
        let coordinate = self.value(call, coordinate);
        let mut at = Vec::new();
        leaves(&self.value_of(coordinate), &mut at);
        let layer = layer.map(|layer| self.word_at(call, layer));
        let compared = compared.map(|compared| self.word_at(call, compared));
        let read = Read {
            group: bound.group,
            binding: bound.binding,
            at: at.into_iter().map(word).collect(),
            layer,
            level,
            compared,
        };
        let texels = Rc::clone(self.texels.as_ref().unwrap_or_else(|| panic!("the test gives no textures: {read:?}")));
        let words = texels(&read);
        let ty = match class {
            ImageClass::Depth { .. } => {
                return Slot::Value(self.evaluate(Expression::Literal(Literal::F32(f32::from_bits(words[0])))));
            }
            ImageClass::Sampled { kind, .. } => self.vector_type(VectorSize::Quad, Scalar { kind, width: 4 }),
            other => panic!("a texture that is not read here: {other:?}"),
        };
        let value = self.of_words(ty, &mut words.into_iter());
        Slot::Value(self.expression_of(&value))
    }

    fn expression(&mut self, call: &mut Call<'_>, handle: Handle<Expression>) -> Slot {
        let mut expression = call.function.expressions[handle].clone();
        // what naga's evaluator is not asked: pointers and memory, and the two built-ins it does not implement
        match expression {
            Expression::FunctionArgument(index) => return call.arguments[index as usize].clone(),
            Expression::GlobalVariable(variable) => {
                return Slot::Place(Place { root: Root::Buffer(variable), path: Vec::new() });
            }
            Expression::LocalVariable(variable) => {
                return Slot::Place(Place { root: Root::Local(call.depth, variable), path: Vec::new() });
            }
            Expression::Load { pointer } => {
                let place = self.place(call, pointer);
                return Slot::Value(self.load(&place));
            }
            Expression::ArrayLength(pointer) => {
                let place = self.place(call, pointer);
                let Root::Buffer(variable) = place.root else {
                    panic!("the length of a local array");
                };
                let (ty, at) = self.located(variable, &place.path);
                let TypeInner::Array { stride, .. } = *ty.inner_with(&self.module.types) else {
                    panic!("the length of what is no array");
                };
                let count = (self.buffer_words(variable).len() as u32 * 4 - at) / stride;
                return Slot::Value(self.evaluate(Expression::Literal(Literal::U32(count))));
            }
            Expression::Access { base, index } => {
                if let Slot::Place(mut place) = self.slot(call, base) {
                    let index = self.value(call, index);
                    place.path.push(self.scalar(index));
                    return Slot::Place(place);
                }
            }
            Expression::AccessIndex { base, index } => {
                if let Slot::Place(mut place) = self.slot(call, base) {
                    place.path.push(index);
                    return Slot::Place(place);
                }
            }
            Expression::Bitcast { expr, ty } => {
                let bits = self.value(call, expr);
                let mut scalars = Vec::new();
                leaves(&self.value_of(bits), &mut scalars);
                let value = self.of_words(ty, &mut scalars.into_iter().map(word));
                return Slot::Value(self.expression_of(&value));
            }
            Expression::Math { fun: MathFunction::Unpack4x8unorm, arg, .. } => {
                let packed = self.value(call, arg);
                let bytes = self.scalar(packed).to_le_bytes();
                let ty = self.vector_type(VectorSize::Quad, Scalar::F32);
                let value = self.of_words(ty, &mut bytes.into_iter().map(|b| (f32::from(b) / 255.0).to_bits()));
                return Slot::Value(self.expression_of(&value));
            }
            Expression::Math { fun: MathFunction::Unpack2x16unorm, arg, .. } => {
                let packed = self.value(call, arg);
                let packed = self.scalar(packed);
                let ty = self.vector_type(VectorSize::Bi, Scalar::F32);
                let halves = [packed & 0xffff, packed >> 16].map(|half| (half as f32 / 65535.0).to_bits());
                let value = self.of_words(ty, &mut halves.into_iter());
                return Slot::Value(self.expression_of(&value));
            }
            Expression::Math {
                fun: fun @ (MathFunction::Unpack2x16float | MathFunction::Unpack2x16snorm | MathFunction::Unpack4x8snorm),
                arg,
                ..
            } => {
                let packed = self.value(call, arg);
                let packed = self.scalar(packed);
                let halves = [packed as u16, (packed >> 16) as u16];
                let values = match fun {
                    MathFunction::Unpack2x16float => halves.map(of_half).to_vec(),
                    MathFunction::Unpack2x16snorm => halves.map(|v| (f32::from(v as i16) / 32767.0).max(-1.0)).to_vec(),
                    _ => packed.to_le_bytes().map(|v| (f32::from(v as i8) / 127.0).max(-1.0)).to_vec(),
                };
                let size = if values.len() == 2 { VectorSize::Bi } else { VectorSize::Quad };
                let ty = self.vector_type(size, Scalar::F32);
                let value = self.of_words(ty, &mut values.into_iter().map(f32::to_bits));
                return Slot::Value(self.expression_of(&value));
            }
            Expression::Math {
                fun: fun @ (MathFunction::Pack2x16float | MathFunction::Pack2x16snorm | MathFunction::Pack4x8snorm),
                arg,
                ..
            } => {
                let given = self.value(call, arg);
                let mut scalars = Vec::new();
                leaves(&self.value_of(given), &mut scalars);
                let bits = if fun == MathFunction::Pack4x8snorm { 8 } else { 16 };
                let packed = scalars.into_iter().enumerate().fold(0, |packed, (i, v)| {
                    let v = f32::from_bits(word(v));
                    let signed = |most: f32| (0.5 + most * v.clamp(-1.0, 1.0)).floor() as i32 as u32;
                    let part = match fun {
                        MathFunction::Pack2x16float => u32::from(to_half(v)),
                        MathFunction::Pack2x16snorm => signed(32767.0) & 0xffff,
                        _ => signed(127.0) & 0xff,
                    };
                    packed | part << (bits * i)
                });
                return Slot::Value(self.evaluate(Expression::Literal(Literal::U32(packed))));
            }
            Expression::Math { fun, arg, arg1: Some(arg1), arg2: Some(arg2), .. }
                if matches!(fun, MathFunction::Mix | MathFunction::SmoothStep) =>
            {
                let [a, b, c] = [arg, arg1, arg2].map(|of| {
                    let value = self.value(call, of);
                    let mut scalars = Vec::new();
                    leaves(&self.value_of(value), &mut scalars);
                    scalars.into_iter().map(|v| f32::from_bits(word(v))).collect::<Vec<_>>()
                });
                let at = |of: &[f32], i: usize| of[i.min(of.len() - 1)];
                let count = a.len().max(c.len());
                let values = (0..count).map(|i| {
                    let (a, b, c) = (at(&a, i), at(&b, i), at(&c, i));
                    match fun {
                        MathFunction::Mix => a * (1.0 - c) + b * c,
                        _ => {
                            let t = ((c - a) / (b - a)).clamp(0.0, 1.0);
                            t * t * (3.0 - 2.0 * t)
                        }
                    }
                });
                let values: Vec<Value> = values.map(|v| Value::Scalar(Literal::F32(v))).collect();
                let shape = self.value(call, arg);
                let value = match self.value_of(shape) {
                    Value::Scalar(_) => values.into_iter().next().expect("a scalar"),
                    Value::Composite(ty, _) => Value::Composite(ty, values),
                };
                return Slot::Value(self.expression_of(&value));
            }
            Expression::Math { fun: MathFunction::Distance, arg, arg1: Some(arg1), .. } => {
                let [a, b] = [arg, arg1].map(|of| {
                    let value = self.value(call, of);
                    let mut scalars = Vec::new();
                    leaves(&self.value_of(value), &mut scalars);
                    scalars.into_iter().map(|v| f32::from_bits(word(v))).collect::<Vec<_>>()
                });
                let squares: f32 = a.iter().zip(&b).map(|(a, b)| (a - b) * (a - b)).sum();
                return Slot::Value(self.evaluate(Expression::Literal(Literal::F32(squares.sqrt()))));
            }
            Expression::Derivative { axis, expr, .. } => {
                let value = self.value(call, expr);
                let slope = match axis {
                    DerivativeAxis::X => SLOPE[0],
                    DerivativeAxis::Y => SLOPE[1],
                    DerivativeAxis::Width => panic!("a width is not run here"),
                };
                let slope = match self.value_of(value) {
                    Value::Scalar(_) => Value::Scalar(Literal::F32(slope[0])),
                    Value::Composite(ty, parts) => {
                        let slopes = slope.iter().take(parts.len());
                        Value::Composite(ty, slopes.map(|&slope| Value::Scalar(Literal::F32(slope))).collect())
                    }
                };
                let slope = self.expression_of(&slope);
                let by_slope = Expression::Binary { op: BinaryOperator::Multiply, left: value, right: slope };
                return Slot::Value(self.evaluate(by_slope));
            }
            Expression::ImageQuery { image, query: ImageQuery::Size { level: None } } => {
                let Root::Buffer(variable) = self.place(call, image).root else {
                    panic!("a local texture");
                };
                let texture = &self.source.global_variables[variable];
                let bound = texture.binding.expect("a bound texture");
                if let TypeInner::Image { dim: ImageDimension::D3, .. } = self.source.types[texture.ty].inner {
                    let sizes = self.volume_sizes.as_ref().unwrap_or_else(|| panic!("the test gives no sizes: {bound:?}"));
                    let size = sizes(bound.group, bound.binding);
                    let ty = self.vector_type(VectorSize::Tri, Scalar::U32);
                    let value = self.of_words(ty, &mut size.into_iter());
                    return Slot::Value(self.expression_of(&value));
                }
                let sizes = Rc::clone(self.sizes.as_ref().unwrap_or_else(|| panic!("the test gives no sizes: {bound:?}")));
                let ty = self.vector_type(VectorSize::Bi, Scalar::U32);
                let value = self.of_words(ty, &mut sizes(bound.group, bound.binding).into_iter());
                return Slot::Value(self.expression_of(&value));
            }
            Expression::ImageSample { image, gather, coordinate, array_index, offset, level, depth_ref, .. } => {
                assert!(gather.is_none() && offset.is_none(), "a gather or an offset is not run here");
                let level = match level {
                    SampleLevel::Exact(level) => Some(self.word_at(call, level)),
                    SampleLevel::Zero => Some(0),
                    SampleLevel::Auto => None,
                    // (by nothing, the level the pixels beside it give: a view of its own size)
                    SampleLevel::Bias(bias) if f32::from_bits(self.word_at(call, bias)) == 0.0 => None,
                    other => panic!("a level that is not run here: {other:?}"),
                };
                return self.texel(call, image, coordinate, array_index, level, depth_ref);
            }
            Expression::ImageLoad { image, coordinate, array_index, level, .. } => {
                let level = level.map(|level| self.word_at(call, level));
                return self.texel(call, image, coordinate, array_index, level, None);
            }
            _ => {}
        }
        // everything else is naga's, its operands replaced by what they came to
        let mut operand = |operand: &mut Handle<Expression>| *operand = self.value(call, *operand);
        match &mut expression {
            Expression::Literal(_) | Expression::Constant(_) | Expression::ZeroValue(_) => {}
            Expression::Compose { components, .. } => components.iter_mut().for_each(operand),
            Expression::Access { base, index } => {
                operand(base);
                operand(index);
            }
            Expression::AccessIndex { base, .. } => operand(base),
            Expression::Splat { value, .. } => operand(value),
            Expression::Swizzle { vector, .. } => operand(vector),
            Expression::Unary { expr, .. } | Expression::As { expr, .. } => operand(expr),
            Expression::Relational { argument, .. } => operand(argument),
            Expression::Binary { left, right, .. } => {
                operand(left);
                operand(right);
            }
            Expression::Select { condition, accept, reject } => {
                operand(condition);
                operand(accept);
                operand(reject);
            }
            Expression::Math { arg, arg1, arg2, arg3, .. } => {
                operand(arg);
                [arg1, arg2, arg3].into_iter().flatten().for_each(operand);
            }
            other => panic!("an expression that is not run here: {other:?}"),
        }
        Slot::Value(self.evaluate(expression))
    }
}

fn leaves(value: &Value, out: &mut Vec<Literal>) {
    match value {
        Value::Scalar(literal) => out.push(*literal),
        Value::Composite(_, parts) => parts.iter().for_each(|part| leaves(part, out)),
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The twin's answers.

/// One call of a case: the function, its arguments' words, and its answer's. For a kernel's entry point, which returns
/// nothing, what a buffer holds after it.
#[derive(Clone, Debug)]
pub struct Asked {
    pub function: String,
    pub arguments: Vec<u32>,
    pub answer: Vec<u32>,
    pub after: Vec<(String, Vec<u32>)>,
}

/// The buffers a case binds, and what it asks of the module that reads them.
#[derive(Clone, Debug, Default)]
pub struct Case {
    pub name: String,
    pub bound: Vec<(String, Vec<u32>)>,
    pub asked: Vec<Asked>,
}

/// Words in hexadecimal; `word*count` is a word repeated.
fn words(text: &str) -> Vec<u32> {
    text.split_whitespace()
        .flat_map(|item| {
            let (word, count) = item.split_once('*').unwrap_or((item, "1"));
            let word = u32::from_str_radix(word, 16).expect("a hex word");
            std::iter::repeat_n(word, count.parse().expect("a count"))
        })
        .collect()
}

/// The cases of a file `render-core/tests/kernel_vectors.rs` wrote (its module text says the form).
pub fn cases(text: &str) -> Vec<Case> {
    let mut out: Vec<Case> = Vec::new();
    for line in text.lines().filter(|line| !line.is_empty() && !line.starts_with('#')) {
        let (key, rest) = line.split_once(' ').expect("a key and its text");
        if key == "case" {
            out.push(Case { name: rest.into(), ..Case::default() });
            continue;
        }
        let case = out.last_mut().expect("a case first");
        let (name, rest) = rest.split_once(':').expect("a name, then its words");
        let name = name.trim().to_string();
        match key {
            "bind" => case.bound.push((name, words(rest))),
            "call" => {
                let (arguments, answer) = rest.split_once(':').expect("the arguments, then the answer");
                let (arguments, answer) = (words(arguments), words(answer));
                case.asked.push(Asked { function: name, arguments, answer, after: Vec::new() });
            }
            "after" => case.asked.last_mut().expect("a call first").after.push((name, words(rest))),
            other => panic!("{other}: not a line of a case"),
        }
    }
    out
}

/// How many of the calls asked each function, so a test can say what it covers.
pub type Tally = std::collections::BTreeMap<String, usize>;

/// How far apart two scalars are: 0 for the same bits or two zeros; for floats their distance in units in the last
/// place of the larger; anything else is infinitely far.
fn apart(got: Literal, want: u32) -> f64 {
    let Literal::F32(got) = got else {
        return if word(got) == want { 0.0 } else { f64::INFINITY };
    };
    let want = f32::from_bits(want);
    if got == want {
        return 0.0;
    }
    if !want.is_finite() {
        return f64::INFINITY;
    }
    let most = got.abs().max(want.abs()).max(f32::MIN_POSITIVE);
    let ulp = f64::from(f32::from_bits(most.to_bits() + 1)) - f64::from(most);
    (f64::from(got) - f64::from(want)).abs() / ulp
}

/// Asks the module of `text` everything `cases` ask it (each case's module fresh) and compares: an integer or a bool
/// exactly; a float within `ulps(function)` units in the last place, or `near(function)` of the answer in absolute
/// terms (what a difference of two larger numbers leaves). The answers that differ are the failure's text, all of
/// them.
pub fn agree(text: &str, cases: &[Case], tolerance: impl Fn(&str) -> (f64, f32)) -> Tally {
    let (tally, differences) = compare(text, cases, tolerance);
    assert!(differences.is_empty(), "{} differences:\n{}", differences.len(), differences.join("\n"));
    tally
}

/// [`agree`]'s answers that differ, a text each.
fn compare(text: &str, cases: &[Case], tolerance: impl Fn(&str) -> (f64, f32)) -> (Tally, Vec<String>) {
    let whole = Evaluator::new(text);
    let mut tally = Tally::new();
    let mut differences = Vec::new();
    for case in cases {
        let mut module = Evaluator::of(Rc::clone(&whole.source));
        for (name, words) in &case.bound {
            module.bind(name, words.clone());
        }
        for asked in &case.asked {
            *tally.entry(asked.function.clone()).or_default() += 1;
            let (ulps, near) = tolerance(&asked.function);
            let floats = |words: &[u32]| words.iter().map(|&w| f32::from_bits(w)).collect::<Vec<_>>();
            let mut compare = |what: &str, got: &[Literal], want: &[u32]| {
                assert_eq!(got.len(), want.len(), "{}: {what}: scalars", case.name);
                let close = |(&got, &want): (&Literal, &u32)| {
                    let within = |got: f32| (got - f32::from_bits(want)).abs() <= near;
                    apart(got, want) <= ulps || matches!(got, Literal::F32(got) if within(got))
                };
                if !got.iter().zip(want).all(close) {
                    differences.push(format!(
                        "{}: {what}({:?} = {:x?})\n    the WGSL: {got:?}\n    the twin: {want:x?} = {:?}",
                        case.name,
                        floats(&asked.arguments),
                        asked.arguments,
                        floats(want),
                    ));
                }
            };
            let got = module.call(&asked.function, &asked.arguments);
            compare(&asked.function, &got, &asked.answer);
            for (buffer, want) in &asked.after {
                let got = module.held(buffer);
                compare(&format!("{} leaves {buffer}", asked.function), &got, want);
            }
        }
    }
    (tally, differences)
}

/// The parts of a module of `render-core/src/kernels/`'s `text` that the kernel the constant `name` of `kernels` is made of.
pub fn kernel_parts<'a>(kernels: &str, text: &'a str, name: &str) -> Vec<&'a str> {
    let (_, kernel) = kernels.split_once(&format!("pub const {name}: Kernel")).expect("the kernel");
    let (_, parts) = kernel.split_once("parts: &[").expect("its parts");
    let (parts, _) = parts.split_once("]],").expect("their end");
    let ends: Vec<usize> = parts.split(|c: char| !c.is_ascii_digit()).filter(|n| !n.is_empty()).map(|n| n.parse().unwrap()).collect();
    ends.chunks(2).map(|part| &text[part[0]..part[1]]).collect()
}

/// The text of the kernel that the constant `name` of `kernels` is: its parts ([`kernel_parts`]), one after the other.
pub fn kernel_text(kernels: &str, text: &str, name: &str) -> String {
    kernel_parts(kernels, text, name).concat()
}

/// The text with each `switch` whose cases return written as the `if`s it is: the evaluator follows no `switch`. One whose
/// cases do something else stands as it is, for what never runs it.
pub fn without_switches(text: &str) -> String {
    let mut out = String::new();
    let mut of: Option<&str> = None;
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        let own = line.trim();
        let returns = lines.peek().is_some_and(|next| next.contains(": { return"));
        if let Some(value) = own.strip_prefix("switch ").filter(|_| returns) {
            of = Some(value.trim_end_matches(" {"));
            continue;
        }
        match of {
            Some(value) if own.starts_with("case ") => {
                let (label, body) = own["case ".len()..].split_once(':').expect("a case and its body");
                assert!(body.trim_start().starts_with("{ return"), "a case that does not return: {own}");
                out.push_str(&format!("if ({value} == {label}) {body}\n"));
            }
            Some(_) if own.starts_with("default:") => out.push_str(&own["default:".len()..]),
            Some(_) if own == "}" => of = None,
            _ => {
                out.push_str(line);
                out.push('\n');
            }
        }
    }
    out
}
