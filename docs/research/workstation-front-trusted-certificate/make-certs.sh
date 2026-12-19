#!/usr/bin/env bash
# make-certs.sh <dir> -- three throwaway authorities and their leaves, written to <dir>, which is a
# directory of the rig's container and never the repository or the workstation.
#
#   estate   stands for the authority that issued the cell's certificate. Its leaf, cell/cell.crt,
#            names *.spa-poc.test and is the only certificate the TLS stand-in presents.
#   front    stands for whoever issues the front's certificate. Three leaves for app1.spa-poc.test:
#            front-1 (the first), front-2 (a renewal under the same authority), and front-expired
#            (issued under a clock ten days back, so it ended eight days ago).
#   other    an authority no store is given until a script says so: front-other, a leaf for the
#            same name, stands for "the authority was replaced".
#
# Each authority's key is deleted as soon as its leaves are signed. The cell's leaf key sits in
# cell/, the front's in ws/: the front and the engines are given only ws/.
set -euo pipefail
umask 077
out="${1:?a directory inside the container}"
mkdir -p "$out/cell" "$out/ws"
cd "$out"
ext() { printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' "$1" > ext.cnf; }
authority() { # name
  faketime -f '-15d' openssl req -x509 -new -newkey rsa:2048 -nodes -sha256 -days 30 \
    -subj "/CN=rig throwaway authority ($1)" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout "ca-$1.key" -out "ws/ca-$1.crt" >/dev/null 2>&1
}
leaf() { # authority, file stem, subject CN, names, [clock offset]
  openssl req -new -newkey rsa:2048 -nodes -sha256 -subj "/CN=$3" -keyout "$2.key" -out leaf.csr >/dev/null 2>&1
  ext "$4"
  if [ -n "${5:-}" ]; then
    faketime -f "$5" openssl x509 -req -in leaf.csr -sha256 -days 2 -CA "ws/ca-$1.crt" -CAkey "ca-$1.key" \
      -CAcreateserial -extfile ext.cnf -out "$2.crt" >/dev/null 2>&1
  else
    openssl x509 -req -in leaf.csr -sha256 -days 2 -CA "ws/ca-$1.crt" -CAkey "ca-$1.key" \
      -CAcreateserial -extfile ext.cnf -out "$2.crt" >/dev/null 2>&1
  fi
  rm -f leaf.csr ext.cnf
}
authority estate
leaf estate cell/cell "rig cell leaf" "DNS:*.spa-poc.test"
authority front
leaf front ws/front-1 "rig front leaf 1" "DNS:app1.spa-poc.test"
leaf front ws/front-2 "rig front leaf 2" "DNS:app1.spa-poc.test"
leaf front ws/front-expired "rig front leaf expired" "DNS:app1.spa-poc.test" "-10d"
authority other
leaf other ws/front-other "rig front leaf other" "DNS:app1.spa-poc.test"
rm -f ca-estate.key ca-front.key ca-other.key ws/*.srl ./*.srl
chmod 644 ws/*.crt cell/*.crt
echo "made: cell/[$(ls cell | tr '\n' ' ')] ws/[$(ls ws | tr '\n' ' ')] authority keys left: $(ls ca-*.key 2>/dev/null | wc -l | tr -d ' ')"
