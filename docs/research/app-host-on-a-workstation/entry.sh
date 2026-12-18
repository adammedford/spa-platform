#!/usr/bin/env bash
# entry.sh -- inside the rig's container: put the "good" throwaway authority where RIG_TRUST says,
# then run rig.mjs. Every store written here is the container's own and goes with the container.
#
#   RIG_TRUST  comma list of:
#     system     the distribution's bundle (update-ca-certificates)
#     nss        the user's shared NSS database, $HOME/.pki/nssdb
#     ffpolicy   Firefox's policies.json, Certificates.Install, system-wide and beside the build
#     ffprofile  a Firefox profile directory whose own cert9.db holds it (RIG_FF=profile uses it)
#   RIG_HOSTS=1  add the stand-in registry host to the container's hosts file, at loopback
set -euo pipefail
ca="$RIG_CERTS/ca-good.crt"
case ",${RIG_TRUST:-none}," in *,system,*)
  cp "$ca" /usr/local/share/ca-certificates/rig-good.crt && update-ca-certificates >/dev/null 2>&1 ;;
esac
case ",${RIG_TRUST:-none}," in *,nss,*)
  mkdir -p "$HOME/.pki/nssdb"
  certutil -d "sql:$HOME/.pki/nssdb" -N --empty-password
  certutil -d "sql:$HOME/.pki/nssdb" -A -t "C,," -n rig-good -i "$ca" ;;
esac
case ",${RIG_TRUST:-none}," in *,ffpolicy,*)
  policy='{"policies":{"Certificates":{"Install":["'"$ca"'"]}}}'
  mkdir -p /etc/firefox/policies && printf '%s' "$policy" > /etc/firefox/policies/policies.json
  for build in /ms-playwright/firefox-*/firefox; do
    mkdir -p "$build/distribution" && printf '%s' "$policy" > "$build/distribution/policies.json"
  done ;;
esac
case ",${RIG_TRUST:-none}," in *,ffprofile,*)
  export RIG_FF_SEED=/tmp/rig-ff-seed
  mkdir -p "$RIG_FF_SEED"
  certutil -d "sql:$RIG_FF_SEED" -N --empty-password
  certutil -d "sql:$RIG_FF_SEED" -A -t "C,," -n rig-good -i "$ca" ;;
esac
if [ "${RIG_HOSTS:-0}" = 1 ]; then
  printf '127.0.0.1 app1.estate.test\n127.0.0.1 x.app1.estate.test\n' >> /etc/hosts
fi
# Beside the installed package, because an ES module resolves its imports from where it sits.
cp /rigsrc/rig.mjs /rig/rig.mjs
cd /rig && exec node rig.mjs
