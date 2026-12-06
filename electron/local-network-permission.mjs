import dgram from 'node:dgram';

const MDNS_ADDRESS = '224.0.0.251';
const MDNS_PORT = 5353;

function encodeDnsName(name) {
  const parts = name.split('.').filter(Boolean);
  return Buffer.concat(parts.map((part) => {
    const value = Buffer.from(part, 'ascii');
    return Buffer.concat([Buffer.from([value.length]), value]);
  }).concat(Buffer.from([0])));
}

export function localNetworkPermissionProbe() {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(1, 4);
  const question = Buffer.concat([
    encodeDnsName('_services._dns-sd._udp.local'),
    Buffer.from([0, 12, 0, 1]),
  ]);
  return Buffer.concat([header, question]);
}

export function requestLocalNetworkPermission(createSocket = dgram.createSocket) {
  if (process.platform !== 'darwin') return;

  const socket = createSocket('udp4');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      socket.close();
    } catch {
      // The probe is best-effort; permission denial is handled by macOS.
    }
  };

  socket.once('error', close);
  socket.bind(0, '0.0.0.0', () => {
    try {
      socket.setMulticastTTL(1);
      socket.send(localNetworkPermissionProbe(), MDNS_PORT, MDNS_ADDRESS, () => setTimeout(close, 1000));
    } catch {
      close();
    }
  });
  setTimeout(close, 5000).unref();
}
