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

export function isStrictWorkflowMode(): boolean {
  const profile = getDeploymentProfile();
  return profile === 'production' || profile === 'dev-mirror' || process.env.NODE_ENV === 'production';
}
