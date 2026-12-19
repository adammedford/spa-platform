# Makes the fixture's binary inputs at run time, the same bytes every time, so that no binary is
# committed and two checkouts build from identical sources.
#   python3 -I gen-assets.py <fixture directory>
# small.png and small.woff2 sit under every bundler's inline limit; big.png and big.woff2 sit over.
# The .woff2 files are not fonts: only the policy check on their URL is observed, never a glyph.
import random, struct, sys, zlib, os

def png(width, height, rng):
    raw = b''.join(b'\x00' + bytes(rng.getrandbits(8) for _ in range(width * 3)) for _ in range(height))
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

root = sys.argv[1]
rng = random.Random(1884)
out = {
    'src/small.png': png(4, 4, rng),
    'src/big.png': png(80, 80, rng),
    'src/small.woff2': bytes(rng.getrandbits(8) for _ in range(600)),
    'src/big.woff2': bytes(rng.getrandbits(8) for _ in range(20000)),
}
for name, data in out.items():
    with open(os.path.join(root, name), 'wb') as f:
        f.write(data)
    print(name, len(data))
