namespace Platform.Registry;

/// <summary>
/// The highest registry <c>schemaVersion</c> a host applies, null for every one its embedded schema
/// accepts. It exists so that a test host can play an older build beside a newer one (#1602 Q1; F-54);
/// nothing in production sets it, and platform configuration has no key for it.
///
/// Registered on its own rather than read off <see cref="RegistrySource"/>, because the registry start
/// line needs it and building the source builds the AWS clients, whose constructors throw with no region
/// configured. A host composed by <c>Program.cs</c> is given one by registering it over the entry
/// point's.
/// </summary>
public sealed record RegistrySchemaCeiling(int? MaxSchemaVersion);
