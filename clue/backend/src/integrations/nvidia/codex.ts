import type { ProviderCodexCompatibilityDescriptor } from '../../api/provider-compatibility.contracts.js';
/** Chat completion success does not establish the pinned Responses/tool protocol. */
export function nimCodexCompatibility(modelId: string): ProviderCodexCompatibilityDescriptor {
  return { provider: { providerId: 'nvidia', displayName: 'NVIDIA NIM' }, model: { modelId }, tier: 'clue_connectable_only', codexUsable: false, verified: false,
    reason: 'Hosted Responses streaming and required tool round-trips have not been verified against the pinned Codex protocol.' };
}
