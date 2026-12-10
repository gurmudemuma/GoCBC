import axios from 'axios';

interface PortalBootstrapConfig {
  key: 'ECTA' | 'BANK' | 'NBE' | 'CUSTOMS' | 'SHIPPING' | 'ECX';
  seedUsername: string;
  seedPassword: string;
  role:
    | 'ECTA_APPROVER'
    | 'BANK_APPROVER'
    | 'NBE_APPROVER'
    | 'CUSTOMS_INSPECTOR'
    | 'SHIPPING_OPERATOR'
    | 'ECX_OPERATOR';
}

async function loginWithRetry(baseURL: string, username: string, password: string): Promise<string> {
  let lastError: any;
  for (let attempt = 1; attempt <= 7; attempt += 1) {
    try {
      const response = await axios.post(
        `${baseURL}/auth/login`,
        { username, password },
        { timeout: 30000 }
      );
      const token = response.data?.data?.token;
      if (!token) throw new Error('Login response did not include token');
      return token;
    } catch (error: any) {
      lastError = error;
      const status = error?.response?.status;
      if (status === 429 && attempt < 7) {
        await new Promise((resolve) => setTimeout(resolve, 12000));
        continue;
      }
      break;
    }
  }
  throw new Error(`Login failed for ${username}: ${lastError?.response?.data?.error?.message || lastError?.message}`);
}

async function getOrganization(baseURL: string, token: string): Promise<string> {
  const response = await axios.get(`${baseURL}/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: 30000,
  });
  return response.data?.data?.user?.organization || '';
}

async function createPortalUser(
  baseURL: string,
  creatorToken: string,
  role: PortalBootstrapConfig['role'],
  organization: string,
  suffix: string
): Promise<{ username: string; password: string }> {
  const username = `wf_${role.toLowerCase()}_${suffix}`;
  const password = 'Test@123';
  const body = {
    username,
    email: `${username}@workflow.local`,
    password,
    fullName: `Workflow ${role} User`,
    role,
    organization,
  };
  await axios.post(`${baseURL}/users`, body, {
    headers: { Authorization: `Bearer ${creatorToken}` },
    timeout: 30000,
  });
  return { username, password };
}

async function bootstrapExporter(
  baseURL: string,
  ectaToken: string,
  seed: string
): Promise<{ username: string; password: string }> {
  const app = await axios.post(
    `${baseURL}/exporters/exporter-applications`,
    {
      companyName: `Workflow Exporter ${seed}`,
      businessLicenseNumber: `BL-${seed}`,
      tinNumber: `${Date.now()}`.slice(-10).padStart(10, '1'),
      email: `wf-exporter-${seed}@example.com`,
      phone: '+251911234567',
      contactPerson: 'Workflow Exporter Contact',
      address: 'Addis Ababa',
      city: 'Addis Ababa',
      region: 'Addis Ababa',
      exporterType: 'individual',
      capitalRequirement: 15000000,
      professionalTaster: 'Workflow Taster',
      tasterCertificate: `WF-TASTER-${seed}`,
      laboratoryFacility: 'yes',
      bankName: 'Commercial Bank of Ethiopia',
      bankAccountNumber: `1000${`${Date.now()}`.slice(-9)}`,
      bankBranch: 'Bole Branch',
      bankBranchName: 'Bole Branch',
    },
    { timeout: 30000 }
  );
  const applicationId = app.data?.data?.applicationId || app.data?.data?.id;
  if (!applicationId) throw new Error('Exporter bootstrap did not return application ID');

  const approve = await axios.post(
    `${baseURL}/exporters/exporter-applications/${applicationId}/approve`,
    {
      exporterId: `EXP-WF-${seed}`,
      ectaLicenseNumber: `ECTA_WF_${seed}`,
      licenseExpiryDate: '2028-12-31',
      bankName: 'Commercial Bank of Ethiopia',
      bankAccountNumber: `1000${`${Date.now()}`.slice(-9)}`,
      bankBranch: 'Bole Branch',
    },
    {
      headers: { Authorization: `Bearer ${ectaToken}` },
      timeout: 30000,
    }
  );
  const approvedExporterId = approve.data?.data?.exporterId || `EXP-WF-${seed}`;

  const reset = await axios.post(
    `${baseURL}/exporters/exporter-applications/${applicationId}/reset-credentials`,
    {},
    {
      headers: { Authorization: `Bearer ${ectaToken}` },
      timeout: 30000,
    }
  );
  const username =
    reset.data?.data?.credentials?.exporterUsername ||
    reset.data?.data?.credentials?.username ||
    approvedExporterId;
  const password = reset.data?.data?.credentials?.tempPassword;
  if (!username || !password) throw new Error('Exporter bootstrap credential reset did not return login credentials');
  return { username, password };
}

function applyPortalCredentials(
  key: PortalBootstrapConfig['key'],
  username: string,
  password: string
): void {
  if (key === 'ECTA') {
    process.env.ECTA_USERNAME = username;
    process.env.ECTA_PASSWORD = password;
  } else if (key === 'BANK') {
    process.env.BANK_USERNAME = username;
    process.env.BANK_PASSWORD = password;
  } else if (key === 'NBE') {
    process.env.NBE_USERNAME = username;
    process.env.NBE_PASSWORD = password;
  } else if (key === 'CUSTOMS') {
    process.env.CUSTOMS_USERNAME = username;
    process.env.CUSTOMS_PASSWORD = password;
  } else if (key === 'SHIPPING') {
    process.env.SHIPPING_USERNAME = username;
    process.env.SHIPPING_PASSWORD = password;
  } else if (key === 'ECX') {
    process.env.ECX_USERNAME = username;
    process.env.ECX_PASSWORD = password;
  }
}

export async function bootstrapWorkflowIdentities(baseURL: string): Promise<void> {
  const seed = `${Date.now()}`.slice(-6);
  const configs: PortalBootstrapConfig[] = [
    { key: 'ECTA', seedUsername: 'ecta_admin', seedPassword: 'password123', role: 'ECTA_APPROVER' },
    { key: 'BANK', seedUsername: 'bank_admin', seedPassword: 'password123', role: 'BANK_APPROVER' },
    { key: 'NBE', seedUsername: 'nbe_admin', seedPassword: 'password123', role: 'NBE_APPROVER' },
    { key: 'CUSTOMS', seedUsername: 'customs_admin', seedPassword: 'password123', role: 'CUSTOMS_INSPECTOR' },
    { key: 'SHIPPING', seedUsername: 'shipping_admin', seedPassword: 'password123', role: 'SHIPPING_OPERATOR' },
    { key: 'ECX', seedUsername: 'ecx_admin', seedPassword: 'password123', role: 'ECX_OPERATOR' },
  ];

  const ectaFallback = { username: 'ecta_admin', password: 'password123' };

  for (const cfg of configs) {
    try {
      const token = await loginWithRetry(baseURL, cfg.seedUsername, cfg.seedPassword);
      const organization = await getOrganization(baseURL, token);
      const creds = await createPortalUser(baseURL, token, cfg.role, organization || cfg.role, `${cfg.key.toLowerCase()}_${seed}`);
      applyPortalCredentials(cfg.key, creds.username, creds.password);
      if (cfg.key === 'ECTA') {
        ectaFallback.username = creds.username;
        ectaFallback.password = creds.password;
      }
      console.log(`✅ Bootstrapped ${cfg.key} workflow user: ${creds.username}`);
    } catch (error: any) {
      console.log(`⚠️  Could not bootstrap ${cfg.key} workflow user; falling back to seed account (${cfg.seedUsername}): ${error.message}`);
      applyPortalCredentials(cfg.key, cfg.seedUsername, cfg.seedPassword);
    }
  }

  try {
    const ectaToken = await loginWithRetry(
      baseURL,
      process.env.ECTA_USERNAME || ectaFallback.username,
      process.env.ECTA_PASSWORD || ectaFallback.password
    );
    const exporterCreds = await bootstrapExporter(baseURL, ectaToken, seed);
    process.env.EXPORTER_USERNAME = exporterCreds.username;
    process.env.EXPORTER_PASSWORD = exporterCreds.password;
    console.log(`✅ Bootstrapped EXPORTER workflow user: ${exporterCreds.username}`);
  } catch (error: any) {
    console.log(`⚠️  Could not bootstrap EXPORTER workflow user: ${error.message}`);
  }
}
