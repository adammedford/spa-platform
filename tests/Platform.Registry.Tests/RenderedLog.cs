using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Platform.Telemetry;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// The lines a logger writes, as stdout carries them: through the platform's own JSON formatter and its
/// redaction, composed by <c>AddPlatformTelemetry</c> as the gateway composes it. A
/// <see cref="CapturedLog"/> alone holds the logger's own text, which no redaction has touched, so a
/// reference the formatter hides is still in it (#2029).
/// </summary>
internal sealed class RenderedLog : IDisposable
{
    private readonly CapturedLog log = new();
    private readonly IHost host;

    public RenderedLog()
    {
        HostApplicationBuilder builder = Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        builder.AddPlatformTelemetry();
        builder.Services.AddSingleton<ILoggerProvider>(log.ProviderFor);
        host = builder.Build();
    }

    /// <summary>The lines as the formatter wrote them, oldest first.</summary>
    public IReadOnlyList<string> Lines => log.Rendered;

    public ILogger<T> CreateLogger<T>() => host.Services.GetRequiredService<ILogger<T>>();

    /// <summary>The Warnings <typeparamref name="T"/> wrote, parsed.</summary>
    public IReadOnlyList<JsonElement> WarningsOf<T>() =>
        [.. log.Json.Where(line =>
            line.GetProperty("level").GetString() == "warning"
            && line.GetProperty("category").GetString() == typeof(T).FullName)];

    public void Dispose() => host.Dispose();
}
