export interface IpInput {
  platform: string;
  protocol: string;
  name: string;
  address: string;
  prefix: string;
  ipv6Address: string;
  ipv6Prefix: string;
  ipv6LinkLocal: string;
  port: string;
  vlan: string;
  mtu: string;
  priority: string;
  networkType: string;
  role: string;
  tpid: string;
  qinq: boolean;
  innerVlan: string;
}
export const PLATFORMS: readonly string[];
export const PROTOCOLS: readonly string[];
export function defaults(): IpInput;
export function isLogicalPort(value: unknown): boolean;
export function generate(input?: Partial<IpInput>): {
  input: IpInput;
  errors: string[];
  warnings: string[];
  config: string[];
  show: string[];
  remove: string[];
};
