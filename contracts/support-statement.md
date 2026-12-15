# Support statement

- **Freezes at:** On landing, after G6's tag. A change to it is a change request, as for every file
  in `contracts/README.md`'s list. Lines that read "Not yet measured", "not yet stated" or "owed"
  are filled in together, as prose, by one change request after each gate tag, with every such line
  that gate's evidence allows; it lands between gates.
- **Read by:** an adopter deciding whether the gateway fits its estate, and whoever answers an
  adopter's question about what the gateway supports
- **Source:** ADR-0007, ADR-0011, ADR-0039

What the gateway promises an adopter it supports, and what it states it does not. It covers the
unit of adoption only: the gateway image, its contracts and `spactl`. A subject this file does not
list carries no promise.

A supported line states what is proved and by what: a test id or a gate. A number the gateway
enforces cites instead the setting that holds it, and the runtime line cites Microsoft's published
support policy. Where more proof is owed, the line says so beside what is proved, and the owed part
is not supported until a test id proves it. A gate's evidence was taken at the commit its tag
names; the hermetic test ids run on every push. Not supported means untested and unpromised,
whether or not it happens to work. It is different from a rejection, which the gateway answers on
purpose under a rule id (`request-gate.md`).

## Supported

| Subject | What is supported | Evidence |
| --- | --- | --- |
| Browsers | A browser that sends Fetch Metadata headers and honours the `__Host-` cookie prefix. The suites drive Chromium. Firefox and WebKit are owed. A browser that sends no Fetch Metadata headers is rejected, 403 `origin_rejected`, as `request-gate.md` → "Rules by path" states, and cannot sign in. | Chromium: the prefix by N-25 and N-26, deployed at G4; Fetch Metadata by F-01 to F-06 and F-08, deployed at G3. Firefox and WebKit: Fetch Metadata owed at G9, by F-42; the prefix in them is owed, with no test id yet. The rejection: N-07, at G4. |
| Identity providers | Any provider that meets `identity-provider-contract.md`, under the profile that contract names for it. Amazon Cognito is proved deployed. | The `standard` profile: F-02 to F-05 and F-08, hermetic at G2, against the project's test identity provider. Cognito: F-02 to F-05 and F-08, deployed at G3, and the deployed runs of G4 to G6. |
| Apps per cell | No limit is enforced on the apps one cell serves, and none is promised: the capacity of a cell is not yet measured. | Not yet measured; set at G8. |
| Fragments per shell | At most 5 fragments per registry entry, unless `Policy:FragmentsPerShell` sets another number. A registry document with more is rejected, as `fragments-per-shell-exceeded`. The default of 5 is a placeholder that G9's measurement replaces, by change request. Composing fragments is owed at G9. | `Policy:FragmentsPerShell` in `platform-config.schema.json`, and its default in `PlatformPolicy`, `src/Platform.Abstractions`. |
| Upstreams | Request and response over HTTP/1.1, as `upstream-contract.md` describes, within its connection bound. Proved against `http` upstreams; an `https` upstream is admitted by configuration and not yet proved, with no test id yet. HTTP/2, which the gateway negotiates only over TLS, is expected, not yet proved; the load test measures it. | F-08, hermetic at G2 and deployed at G3. N-11 and N-12, hermetic at G4. N-33, N-34 and N-35, hermetic, at no gate yet. |
| Runtime | .NET 10, a long-term support release. The gateway's support for it ends no later than Microsoft's end of support for .NET 10, 14 November 2028. Moving the gateway to another runtime is a change request. | The image is built on the .NET 10 runtime. The date is Microsoft's published .NET support policy. |
| Hosting | The gateway runs on AWS, needing what `runtime-contract.md` lists. | G3 to G6, deployed, as an ECS task. |

## Not supported

| Subject | What | What an adopter will see |
| --- | --- | --- |
| Browsers | A browser that does not honour the `__Host-` cookie prefix. | No promise. The defence against a sibling host planting a platform cookie rests on the prefix (`http-contract.md`, Cookies). |
| Upstreams | WebSockets, server-sent events and any other long-lived stream. | No promise and no test. Whether one passes through the gateway is unpromised. This withdraws nothing `upstream-contract.md` states about how a long response is timed. |
| Hosting | Running the gateway off AWS. | No promise and no test. The image needs what `runtime-contract.md` lists, S3 and Parameter Store among them. ADR-0039 names "an adopter off ECS or off AWS" as a trigger that would change it. |

## Service objectives

Service objectives: not yet stated.
