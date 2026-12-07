// Installs the model import pipeline as the scene's model importer (ADR 0504). Its own module so that the engine's
// entry points can import it for the effect alone: its declarations are empty, so `myco`'s reach no three.js type.
import { setModelImporter } from "../scene/models";
import { disposeModel, parseModel, storeModelLightmapUvs } from "./parse";

setModelImporter({ load: (path, url, settings) => parseModel(path, url, settings), dispose: disposeModel, storeLightmapUvs: storeModelLightmapUvs });
