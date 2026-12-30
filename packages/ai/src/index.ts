// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export {
  type Ai,
  type AiCallError,
  type AiImage,
  type AiResult,
  type CreateAiArgs,
  createAi,
  getInstanceAi,
  type ResolvedModel
} from "./ai";
export * from "./features";
export {
  type InstanceAiConfig,
  instanceAiConfig,
  readInstanceAiConfig
} from "./instance";
export {
  builtInModels,
  createAdapter,
  listProviderModels,
  PROVIDER_DEFAULT_MODELS,
  type ProviderCredentials,
  providerCapabilities
} from "./providers";
export {
  type AiGates,
  type AiOff,
  type CompanyAiConfig,
  type KeySource,
  type Resolution,
  resolveModel
} from "./resolve";
