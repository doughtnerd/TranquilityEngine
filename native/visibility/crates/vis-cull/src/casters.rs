//! Shadow caster culling: which casters' world boxes reach the inside of a set of planes, and are big enough to see.
//! The boxes are in columns, so the compiler tests four at a time.

/// How far (metres) outside a plane a box still counts: single precision over a few kilometres.
const SLACK: f32 = 1e-3;

/// Where the camera is, and the smallest radius over distance a caster needs (ADR 0710).
#[derive(Clone, Copy, Debug)]
pub struct Size {
    pub eye: [f32; 3],
    pub threshold: f32,
}

/// One cascade's last answer.
#[derive(Default)]
struct Query {
    inside: Vec<u8>,
    /// A number an owner, growing when one of its casters came or went.
    versions: Vec<u32>,
    /// How many of each owner's casters are inside.
    counts: Vec<u32>,
}

/// The casters' boxes, and each query's last answer.
#[derive(Default)]
pub struct Casters {
    capacity: usize,
    owner_capacity: usize,
    /// Six columns of `capacity`: min x, y, z, then max x, y, z.
    pub boxes: Vec<f32>,
    /// What each caster belongs to (its batch), as an index.
    pub owners: Vec<u32>,
    queries: Vec<Query>,
    now: Vec<u8>,
}

impl Casters {
    /// Room for `n` casters of `owners` owners. The columns move: the caller writes them again.
    pub fn reserve(&mut self, n: usize, owners: usize) {
        self.capacity = n;
        self.owner_capacity = owners;
        self.boxes.resize(n * 6, 0.0);
        self.owners.resize(n, 0);
        self.now.resize(n, 0);
        for q in &mut self.queries {
            q.inside.resize(n, 0);
            q.versions.resize(owners, 0);
            q.counts.resize(owners, 0);
        }
    }

    /// Test the first `n` casters against `planes` (a, b, c, d each, pointing inwards) and `size`, as query `query`.
    pub fn cull(&mut self, query: usize, n: usize, planes: &[f32], size: Option<Size>) {
        let cap = self.capacity;
        let n = n.min(cap);
        while self.queries.len() <= query {
            self.queries.push(Query {
                inside: vec![0; cap],
                versions: vec![0; self.owner_capacity],
                counts: vec![0; self.owner_capacity],
            });
        }
        let column = |i: usize| &self.boxes[i * cap..i * cap + n];
        let now = &mut self.now[..n];
        now.fill(1);
        for p in planes.chunks_exact(4) {
            // The box's corner furthest along the plane's normal.
            let side = |axis: usize| if p[axis] >= 0.0 { axis + 3 } else { axis };
            let (x, y, z) = (column(side(0)), column(side(1)), column(side(2)));
            let d = p[3] + SLACK;
            for i in 0..n {
                now[i] &= u8::from(p[0] * x[i] + p[1] * y[i] + p[2] * z[i] + d >= 0.0);
            }
        }
        if let Some(s) = size {
            let (x0, y0, z0) = (column(0), column(1), column(2));
            let (x1, y1, z1) = (column(3), column(4), column(5));
            let t = s.threshold * s.threshold;
            for i in 0..n {
                let (ex, ey, ez) = (
                    (x1[i] - x0[i]) * 0.5,
                    (y1[i] - y0[i]) * 0.5,
                    (z1[i] - z0[i]) * 0.5,
                );
                let (dx, dy, dz) = (
                    x0[i] + ex - s.eye[0],
                    y0[i] + ey - s.eye[1],
                    z0[i] + ez - s.eye[2],
                );
                now[i] &=
                    u8::from(ex * ex + ey * ey + ez * ez >= t * (dx * dx + dy * dy + dz * dz));
            }
        }
        let q = &mut self.queries[query];
        q.counts.fill(0);
        for i in 0..n {
            if now[i] != 0 {
                if let Some(c) = q.counts.get_mut(self.owners[i] as usize) {
                    *c += 1;
                }
            }
            if now[i] != q.inside[i] {
                q.inside[i] = now[i];
                if let Some(v) = q.versions.get_mut(self.owners[i] as usize) {
                    *v = v.wrapping_add(1);
                }
            }
        }
    }

    /// The answer of a query that has run: 1 a caster inside.
    pub fn inside(&self, query: usize) -> &[u8] {
        &self.queries[query].inside
    }

    /// A query's number an owner: the same while the same casters of it are inside.
    pub fn versions(&self, query: usize) -> &[u32] {
        &self.queries[query].versions
    }

    /// How many of each owner's casters a query found inside.
    pub fn counts(&self, query: usize) -> &[u32] {
        &self.queries[query].counts
    }
}
