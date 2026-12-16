export interface FabricOrdererEndpoint {
  url: string;
  serverName?: string;
}

export interface FabricConsenterAddress {
  host: string;
  port: number;
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, '');
}

export function matchesFabricConsenter(
  endpoint: FabricOrdererEndpoint,
  consenter: FabricConsenterAddress
): boolean {
  try {
    const url = new URL(endpoint.url);
    const endpointPort = Number(url.port || (url.protocol === 'grpcs:' ? 443 : 80));
    const consenterHost = normalizeHost(consenter.host);
    const endpointAddressMatches =
      normalizeHost(url.hostname) === consenterHost && endpointPort === consenter.port;
    const serverNameMatches = endpoint.serverName !== undefined &&
      normalizeHost(endpoint.serverName) === consenterHost;

    return endpointAddressMatches || serverNameMatches;
  } catch {
    return false;
  }
}
