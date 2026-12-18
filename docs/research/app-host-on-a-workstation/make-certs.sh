#!/usr/bin/env bash
# make-certs.sh <dir> -- two throwaway authorities and their leaves, written to <dir>, which must be
# outside the repository: "good" is the one a run puts in a trust store, "bad" is never trusted by
# anything and stands for a later certificate error. Keys are made here, used by the rig's listeners,
# and deleted with the directory. Nothing is added to any store by this script.
set -euo pipefail
umask 077
out="${1:?a directory outside the repository}"
mkdir -p "$out"
cd "$out"
names="DNS:app1.localhost,DNS:app2.localhost,DNS:app3.localhost,DNS:x.app1.localhost,DNS:localhost,DNS:app1.estate.test,DNS:x.app1.estate.test"
for ca in good bad; do
  openssl req -x509 -new -newkey rsa:2048 -nodes -sha256 -days 2 \
    -subj "/CN=rig throwaway authority ($ca)" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout "ca-$ca.key" -out "ca-$ca.crt" >/dev/null 2>&1
  openssl req -new -newkey rsa:2048 -nodes -sha256 -subj "/CN=rig leaf ($ca)" \
    -keyout "leaf-$ca.key" -out "leaf-$ca.csr" >/dev/null 2>&1
  printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' "$names" > ext.cnf
  openssl x509 -req -in "leaf-$ca.csr" -sha256 -days 2 -CA "ca-$ca.crt" -CAkey "ca-$ca.key" \
    -CAcreateserial -extfile ext.cnf -out "leaf-$ca.crt" >/dev/null 2>&1
  rm -f "leaf-$ca.csr" ext.cnf "ca-$ca.key" "ca-$ca.srl"
done
echo "made: $(ls | tr '\n' ' ')"
