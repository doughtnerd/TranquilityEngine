/**
 * Myco Engine core API (ADR 0135): what the public `myco` module (`src/myco.ts`) re-exports, alongside
 * the first-party plugins' runtime halves. three.js and Rapier are never part of this surface
 * (ADR 0010).
 */
// Model files load through the model import pipeline, and sidecars read every built-in kind's section (ADR 0504).
import "./models/install";
import "./importSections";
export { Engine, type EngineOptions } from "./boot/Engine";
export type { WorldKind, TimeState } from "./core/World";
export type { Bootstrap, BootstrapConfig, BootstrapEngine, BootstrapSetting, LinkConfig, ReplicationSettings, SystemSelection, WorldConfig, WorldHandle, WorldLoadOptions, WorldTag } from "./core/worlds";
export { WORLD_STATES, WorldUnloadedError, type WorldChange, type WorldState } from "./core/worldLifecycle";
export type { LoadPhase, LoadProgress, LoadProgressCallback } from "./core/loadProgress";
export type { NetworkTime } from "./core/networkTime";
export { Connection, ConnectionState, defineInput, defineRpc, str, MAX_STR_BYTES, type ConnectionNode, type ConnectionStateValue, type InputDef, type InputOptions, type InputStats, type InputValues, type RpcDef, type RpcRow, type RpcSchema, type RpcTarget, type RpcValues, type StringType } from "./net/messages";
export { Lobby, type LobbyConnectOptions, type LobbyProfile } from "./net/lobby/client";
export { Match, type MatchInfo, type MatchPlayer } from "./net/lobby/match";
export type { LobbyOptions } from "./core/lobbyOptions";
export type { LobbyMe, LobbyMember, LobbyRoom, LobbyRoomInfo, LobbyRoomState, LobbyState } from "./net/lobby/protocol";
export { Replicated } from "./net/Replicated";
export { Interest } from "./net/interest";
export { replicate, type DataReplication, type ReplicatedSettings, type ReplicationMode } from "./net/replication";
export type { FieldEncoding } from "./net/codec";
export { isResimulating, predictedTick } from "./net/prediction";
export { Component, GameBehavior, Waits, type LifecycleHooks, type PhysicsCollision, type PhysicsControllerHit } from "./core/Component";
export { Time } from "./core/Time";
export { Color, Mathf, Plane, Quaternion, Ray, Vector2, Vector3, DEG2RAD, RAD2DEG, type RotationOrder, type Vec2Like, type Vec3Like, type Vec2Input, type Vec3Input } from "./core/math";
// The engine curve, which a tween's `ease` may be: `[[x, y], [x, y, "smooth"], …]` over 0–1; and the colour gradient.
export type { Curve } from "./core/curve";
export { evaluateGradient, type Gradient } from "./core/gradient";
export { ASSET_FIELD_KINDS, AssetRef, PlainObject, behavior, component, field, getComponentClass, getComponentId, getComponentOptions, getFields, registerComponent, registerComponentAlias, resolveComponentId, type AssetFieldKind, type KnownAssetFieldKind, type ComponentOptions, type FieldChoice, type FieldChoices, type FieldOptions, type FieldType, type ListFieldType } from "./core/registry";
export { bool, defineBuffer, defineComponent, f32, f64, i8, i16, i32, list, ref, str16, str32, str64, str128, str256, str512, u8, u16, u32, type BufferDef, type ColumnArray, type Columns, type DataComponentDef, type DataInit, type DataValues, type DataView, type KeyOfId, type FieldInit as DataFieldInit, type FieldType as DataFieldType, type FieldValue as DataFieldValue, type FixedStringType, type ListType, type ListView, type RefJSON, type RefTarget, type RefType, type ScalarSchema, type ScalarType, type Schema, type StringColumn } from "./core/data";
export {
  defineSystem,
  system,
  systemGroup,
  updateAfter,
  updateBefore,
  updateInGroup,
  SystemGroup,
  InitializationSystemGroup,
  FixedStepSimulationSystemGroup,
  SimulationSystemGroup,
  PresentationSystemGroup,
  InputSystemGroup,
  UISystemGroup,
  any,
  none,
  type AnyTerm,
  type NoneTerm,
  type ISystem,
  type Query,
  type QueryOf,
  type QueryTerm,
  type Row,
  type RowFilter,
  type RunChildren,
  type SystemDef,
  type SystemOptions,
  type SystemRef,
  type SystemState,
} from "./core/systems";
export { PredictedSimulationSystemGroup } from "./net/predictedGroup";
export { defineWorldService, worldService, type WorldServiceKey } from "./core/worldServices";
export type { InputJoinPolicy, ProjectSettings, ProjectSettingsInput, ScaleMode } from "./core/settings";
export type { AntialiasMode, CrowdShadows, GraphicsSettings, OcclusionBufferQuality, ParticleQuality, QualityTier, ShaderLevel, ShadowQuality, UpscaleMode, WaterQuality, WaterQualityLimits } from "./core/graphics";
export { Graphics } from "./render/Graphics";

export { GameObject, type InstantiateOptions } from "./core/GameObject";
export { LayerMask } from "./core/layers";
export { Transform } from "./core/Transform";
export { LocalToWorld } from "./core/LocalToWorld";
export { SceneManager, type LoadSceneOptions } from "./scene/SceneManager";
// World partition (ADR 0786 §1.7): the facade, the components that steer it, and its types.
export { WorldPartition, type CellState, type LayerState, type PartitionBounds, type PartitionCell, type PartitionCellListener, type PartitionPoint, type PrepareOptions as PartitionPrepareOptions, type WorldPartitionStats } from "./scene/partition/WorldPartition";
export { Streaming, StreamingSource } from "./scene/partition/components";
export type { SourcePriority, StreamingMode } from "./scene/partition/types";
export { SceneInstance, registerSceneMigration, type SceneFile } from "./scene/SceneLoader";
export { scene, prefab, asset, setField, SceneBuilder, PrefabBuilder, NodeBuilder, type InstanceOptions, type NodeComponentOptions, type ComponentEntry, type NodeEntry, type OverrideEntry } from "./scene/sceneBuilder";
export { Assets, type AssetSource } from "./scene/Assets";
export type { ImportPlatform, ImportSettings, PlatformOverrides, TextureCompression, ModelNormals, ModelUpAxis, SpriteSlice, TextureFilter, TextureWrap } from "./scene/importSettings";
export type { MaterialSettings, MaterialShader } from "./scene/material";

// Render Components defined here but owned by a plugin (SpriteRenderer, ParticleSystem, WaterSurface…) are exported
// by that plugin's `runtime/public.ts`, not here.
export { Camera, Fog, FogVolume, IndoorFog, LODGroup, LensFlare, Light, PlanarReflectionProbe, ReflectionProbe, WindZone, type FogColorMode, type FogMode, type IndirectLighting, type LightAreaShape, type LightBakeMode, type LightShadowQuality, type LightType, type LightUnit, type LodFade, type MaterialPropertyValue, type ProbeRefresh, type Projection, type VolumetricSampling } from "./render/components";
export type { FilmGrainType } from "./render/filmGrain";
export type { PlanarRefresh, PlanarResolution } from "./render/planarReflection";
export type { LodVisibility, OcclusionRole } from "./render/visibility/types";
export { CameraViewOffset } from "./render/cameraViewOffset";
export { Material, type MaterialValue } from "./render/Material";
export type { WaterWave } from "./render/water/gerstner";
export type { FrameStats } from "./render/frameStats";
export type { RenderCoreSwitches } from "./render/core/flags";
export { CUBEMAP_FORMAT, parseCubemap, formatCubemap, type CubemapFaces, type CubeFace } from "./sky/cubemapFormat";

export type { NavAgentType, NavArea, NavigationSettings } from "./nav/settings";

// Text localisation (ADR 0356 §6): string keys resolved through the language's fallback chain, ICU messages on `Intl`.
export { Locale, LocalText, type LocaleLanguage, type MessageArg, type MessageArgs } from "./localisation/Locale";
export { t, tHtml } from "./localisation/t";

export { Input } from "./input/Input";
export { ActionEvents, ActionPhase, axis, axisOf, button, chordOf, defineActions, dpad, vec2, vec3, type ActionEvent, type ActionEventPhase, type ActionOptions, type ActionReader, type ActionSetDef, type ActionSetOptions, type ActionSetView, type ActionType, type BindingSpec } from "./input/actions";
export { DEFAULT_CONTEXT, DEFAULT_CONTEXT_PATH, InputContext, defineInputContext, type InputContextSpec, type MappingSpec, type ModifierSpec, type TriggerSpec, type TriggerType } from "./input/contexts";
export { ACTION_SET_EXTENSION, actionSetFromData, actionSetProblems, defineActionsFromData, type ActionSetFile, type ActionSetFileAction, type ActionSetProblem } from "./input/actionAssets";
export type { CustomTriggerSpec } from "./input/contextTypes";
export { TriggerState, defineTrigger, type CustomTrigger, type TriggerFactory, type TriggerStateValue, type TriggerWorld } from "./input/triggers";
export { ConnectionPlayer } from "./input/inputNet";
export { GAMEPAD_AXES, GAMEPAD_BUTTONS, PEN_BUTTONS, TOUCH_SLOTS, type DeviceFamily } from "./input/controls";
export { DeviceEvents, DeviceKind, GamepadState, InputDevice, PenState, TouchState, type DeviceEvent } from "./input/deviceEntities";
export type { DeviceEventSink, GamepadInfo } from "./input/devices";
export type { TriggerEffect } from "./input/triggerEffects";
export { InputPlayers, PlayerInput } from "./input/facade";
export { ControlledBy, InputPlayer, PlayerJoined, PlayerLeft, type PlayerChange } from "./input/players";
export type { InputAccessibility, InputProfileData, InputProfileRemoval } from "./input/profiles";
export type { InputPrompt } from "./input/prompts";
export { InputGlyphs, type InputGlyph } from "./input/glyphs";
export { DEFAULT_REBIND_CANCEL, RebindRequest, RebindResults, type RebindCancelReason, type RebindOptions, type RebindResult, type UnbindOptions } from "./input/rebind";
export { Storage, MemoryStorage, type StorageBackend } from "./platform/Storage";
