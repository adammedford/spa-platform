using System.Globalization;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Spactl;

/// <summary>
/// What a registry write would change, as a dry run prints it (#1627): line-oriented and stable, so a
/// pull request can quote it. The live and the proposed documents are compared entry by entry, keyed by
/// <c>appId</c>; an entry the change leaves alone prints nothing. The document is printed as it is
/// written, so a secret prints as its reference (<c>clientSecretRef</c>), never as a value.
///
/// <code>
/// Next revision: 4
/// Live revision: 3
/// changed orders
///   ~ release: "r1" -> "r2"
/// added reports
///   + host: "reports.example.test"
/// removed billing
///   - host: "billing.example.test"
/// </code>
///
/// A property's path joins member names with dots. An array of objects that each carry a distinct
/// <c>fragmentId</c> (fragments) or <c>name</c> (apis) is keyed by it, <c>fragments[reports].release</c>,
/// so an insertion does not renumber its neighbours; any other array is one value. When the items both
/// sides hold change order, one more line prints each side's keys in order,
/// <c>~ fragments order: ["a","b"] -> ["b","a"]</c>: the fragments' order is the one the gateway lists
/// their schemes and merges their content security policy additions in (registry.schema.json,
/// <c>$defs/fragments</c>), so a reorder alone is a change. Values are compact JSON. Proposed entries
/// come in document order, then removed ones in live order.
/// </summary>
internal static class RegistryDiff
{
    /// <summary>The members that key an array of objects, tried in this order.</summary>
    private static readonly string[] Keys = ["fragmentId", "name"];

    /// <summary>Compact JSON with quotes and CSP sources (<c>'self'</c>, <c>'sha256-…'</c>) printed as written.</summary>
    private static readonly JsonSerializerOptions Compact = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    public static List<string> Lines(JsonObject? live, JsonObject proposed, long nextRevision, long? liveRevision)
    {
        List<string> lines =
        [
            "Next revision: " + nextRevision.ToString(CultureInfo.InvariantCulture),
            "Live revision: " + (liveRevision?.ToString(CultureInfo.InvariantCulture) ?? "none"),
        ];

        // The document's own members, apart from the revision printed above and the apps compared below.
        List<string> top = [];
        Compare("", Without(live), Without(proposed), top);
        lines.AddRange(top);

        Dictionary<string, JsonObject> before = Entries(live?["apps"]);
        Dictionary<string, JsonObject> after = Entries(proposed["apps"]);
        foreach ((string appId, JsonObject entry) in after)
        {
            List<string> changes = [];
            Compare("", before.GetValueOrDefault(appId), entry, changes);
            if (changes.Count > 0)
            {
                lines.Add((before.ContainsKey(appId) ? "changed " : "added ") + appId);
                lines.AddRange(changes.Select(change => "  " + change));
            }
        }

        foreach ((string appId, JsonObject entry) in before.Where(pair => !after.ContainsKey(pair.Key)))
        {
            List<string> changes = [];
            Compare("", entry, null, changes);
            lines.Add("removed " + appId);
            lines.AddRange(changes.Select(change => "  " + change));
        }

        return lines;
    }

    private static JsonObject? Without(JsonObject? document)
    {
        if (document is null)
        {
            return null;
        }

        JsonObject copy = document.DeepClone().AsObject();
        copy.Remove("revision");
        copy.Remove("apps");
        return copy;
    }

    /// <summary>The entries of an apps array by appId, in document order; one with no string appId is skipped (the validator refuses it).</summary>
    private static Dictionary<string, JsonObject> Entries(JsonNode? apps)
    {
        Dictionary<string, JsonObject> entries = new(StringComparer.Ordinal);
        foreach (JsonObject entry in (apps as JsonArray)?.OfType<JsonObject>() ?? [])
        {
            if (entry["appId"] is JsonValue id && id.TryGetValue(out string? appId))
            {
                entries.TryAdd(appId, entry);
            }
        }

        return entries;
    }

    /// <summary>Appends a line per leaf that differs between <paramref name="old"/> and <paramref name="new"/> under <paramref name="path"/>.</summary>
    private static void Compare(string path, JsonNode? old, JsonNode? @new, List<string> lines)
    {
        if (old is null && @new is null)
        {
            return;
        }

        if (old is JsonObject oldObject && @new is JsonObject newObject)
        {
            foreach ((string name, JsonNode? value) in newObject)
            {
                Compare(Join(path, name), oldObject[name], value, lines);
            }

            foreach ((string name, JsonNode? value) in oldObject.Where(member => !newObject.ContainsKey(member.Key)))
            {
                Compare(Join(path, name), value, null, lines);
            }

            return;
        }

        if (Keyed(old) is { } oldItems && Keyed(@new) is { } newItems)
        {
            foreach ((string key, JsonObject item) in newItems)
            {
                Compare($"{path}[{key}]", oldItems.GetValueOrDefault(key), item, lines);
            }

            foreach ((string key, JsonObject item) in oldItems.Where(pair => !newItems.ContainsKey(pair.Key)))
            {
                Compare($"{path}[{key}]", item, null, lines);
            }

            List<string> oldOrder = Order(old!, oldItems);
            List<string> newOrder = Order(@new!, newItems);
            if (!oldOrder.Where(newItems.ContainsKey).SequenceEqual(newOrder.Where(oldItems.ContainsKey), StringComparer.Ordinal))
            {
                lines.Add($"~ {path} order: {JsonSerializer.Serialize(oldOrder, Compact)} -> {JsonSerializer.Serialize(newOrder, Compact)}");
            }

            return;
        }

        // One side alone: an added or removed object or keyed array prints leaf by leaf, as a whole entry does.
        if (old is null && Expands(@new))
        {
            Compare(path, Empty(@new!), @new, lines);
            return;
        }

        if (@new is null && Expands(old))
        {
            Compare(path, old, Empty(old!), lines);
            return;
        }

        if (old is null)
        {
            lines.Add($"+ {path}: {Print(@new)}");
        }
        else if (@new is null)
        {
            lines.Add($"- {path}: {Print(old)}");
        }
        else if (!JsonNode.DeepEquals(old, @new))
        {
            lines.Add($"~ {path}: {Print(old)} -> {Print(@new)}");
        }
    }

    /// <summary>A non-empty object or keyed array; an empty one prints as one value, so it is not lost.</summary>
    private static bool Expands(JsonNode? node) => node is JsonObject { Count: > 0 } || Keyed(node) is { Count: > 0 };

    private static JsonNode Empty(JsonNode node) => node is JsonObject ? new JsonObject() : new JsonArray();

    /// <summary>
    /// An array of objects keyed by the first of <see cref="Keys"/> that every item carries as a
    /// distinct string, or null. An empty array is keyed, so it compares with a keyed one.
    /// </summary>
    private static Dictionary<string, JsonObject>? Keyed(JsonNode? node)
    {
        if (node is not JsonArray array || array.Any(item => item is not JsonObject))
        {
            return null;
        }

        foreach (string key in Keys)
        {
            Dictionary<string, JsonObject> items = new(StringComparer.Ordinal);
            foreach (JsonObject item in array.Cast<JsonObject>())
            {
                if (item[key] is not JsonValue value || !value.TryGetValue(out string? id) || !items.TryAdd(id, item))
                {
                    items.Clear();
                    break;
                }
            }

            if (items.Count == array.Count)
            {
                return items;
            }
        }

        return null;
    }

    /// <summary>The keys of a keyed array in the array's own order, which a dictionary does not promise to keep.</summary>
    private static List<string> Order(JsonNode array, Dictionary<string, JsonObject> items) =>
        [.. array.AsArray().Select(item => items.First(pair => ReferenceEquals(pair.Value, item)).Key)];

    private static string Join(string path, string name) => path.Length == 0 ? name : path + "." + name;

    private static string Print(JsonNode? node) => node?.ToJsonString(Compact) ?? "null";
}
