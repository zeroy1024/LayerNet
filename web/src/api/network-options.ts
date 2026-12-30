// Only non-secret network intent is represented in a saved policy.
export const dnsKinds = ['A','AAAA','CNAME','TXT','MX','NS','PTR','SRV','SOA','HINFO','NAPTR','CERT','SSHFP','TLSA','CSYNC','SVCB','HTTPS','OPENPGPKEY','CAA','ANAME'] as const
export type DnsRecord = {name:string;kind:typeof dnsKinds[number];value:string;ttl?:number}
export type Zone = {origin:string;ttl?:number;records:DnsRecord[]}
export type Dns = {domain?:string;zones?:Zone[]}
export type Grant = {expiry_unix:number;allow_relay:boolean;reusable:boolean}
export type DerpEndpoint = {url:string;region?:string;enabled:boolean}
export type Derp = {enabled:boolean;endpoints:DerpEndpoint[]}
export type NetworkOptions = {
  dns?:Dns
  credentials?:Record<string,Grant>
  peer_keys?:Record<string,string>
  derp?:Derp
}

export type DerpMap = {endpoints:DerpEndpoint[];skipped:number}
