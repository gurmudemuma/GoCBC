export type DeploymentProfile = 'development' | 'dev-mirror' | 'production';

function normalizeProfile(raw: string | undefined): string {
  return String(raw || '').trim().toLowerCase();
}

export function getDeploymentProfile(): DeploymentProfile {
  const profile = normalizeProfile(process.env.CECBS_DEPLOYMENT_PROFILE);
  if (profile === 'production') return 'production';
  if (profile === 'dev-mirror' || profile === 'development-mirror') return 'dev-mirror';
  return 'development';
}

export function isProductionMode(): boolean {
  return process.env.NODE_ENV === 'production' || getDeploymentProfile() === 'production';
}

export function isLocalTestSimulationMode(): boolean {
  return process.env.CECBS_LOCAL_TEST_SIMULATIONS_ENABLED === 'true' &&
    getDeploymentProfile() === 'dev-mirror' &&
    process.env.NODE_ENV !== 'production';
}

export function isStrictWorkflowMode(): boolean {
  const profile = getDeploymentProfile();
  return profile === 'production' || profile === 'dev-mirror' || process.env.NODE_ENV === 'production';
}

export function isCbeBirrMockEnabled(): boolean {
  return process.env.CBE_BIRR_MOCK_ENABLED !== 'false' &&
    (!isStrictWorkflowMode() || isLocalTestSimulationMode());
}

export function isMobileBankingMockEnabled(): boolean {
  return !isStrictWorkflowMode() || isLocalTestSimulationMode();
}
