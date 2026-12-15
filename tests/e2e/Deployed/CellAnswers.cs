using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Gateway.E2ETests.Stack;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The cell's recorded answers, written from typed state (#1734, #1700's ticket 1): the AWS CLI's JSON
/// for the gateway's lines, the service's tasks with their states, the live registry, the service's
/// deployments and desired count, the session items and the metric periods. A consumer's test scripts
/// that state and never a CLI envelope or an argv position, so a change to what AWS answers lands here
/// once. A command is matched by its subcommand and its named flags, so reordered flags are answered
/// alike; a command with no state scripted for it is answered as the recording runner's failure, an
/// exit its command does not accept, so an unscripted call is seen (Q11). It answers <c>aws</c> alone,
/// and <see cref="Runner"/> composes it with a test's own terraform, spactl and git answers in one
/// <see cref="RecordedRunner"/>, so every call stays in one ordered call log. It imports nothing from the
/// bench or the cell scripts' doubles (#305 Q3). <c>CellAwsTests</c> keeps one hand-written envelope per
/// shape, which pins the CLI's format; <c>CellAnswersTests</c> proves each envelope here parses back to its
/// state through the class that reads it.
/// </summary>
internal sealed class CellAnswers
{
    /// <summary>The account and Region the ARNs here name; every reader keeps only what follows the last slash.</summary>
    private const string Arns = "arn:aws:ecs:us-east-1:111122223333";

    /// <summary>
    /// The exit an unscripted command gets when its command does not accept it: the CLI's own for an
    /// error it does not otherwise classify (https://docs.aws.amazon.com/cli/latest/topic/return-codes.html).
    /// </summary>
    private const int UnscriptedExit = 255;

    /// <summary>The registry object's key, contracts/platform-config.schema.json -> Registry.Key, written here and not taken from the reader.</summary>
    private const string RegistryObject = "/registry/registry.json";

    private readonly List<(string TaskId, string Reason)> stopped = [];
    private readonly List<int> scaledTo = [];

    /// <summary>The gateway's lines each <c>logs filter-log-events</c> answers, given what it asked for; null leaves the read unscripted.</summary>
    public Func<LogQuery, IEnumerable<CellLine>>? Lines { get; set; }

    /// <summary>The service's tasks, one set per <c>describe-tasks</c> answered in turn, the last answering every later read; null leaves the reads unscripted.</summary>
    public IReadOnlyList<IReadOnlyList<CellTask>>? TaskSets { get; set; }

    /// <summary>The gateway service as <c>describe-services</c> answers it, read when asked; null leaves the service unscripted.</summary>
    public Func<CellService>? Service { get; set; }

    /// <summary>The live registry document the bucket holds, read when asked; null leaves it unscripted.</summary>
    public Func<JsonNode>? Registry { get; set; }

    /// <summary>The session table's items each <c>dynamodb scan</c> reads, given what it asked for; null leaves the scans unscripted. The builder applies the scan's key filter and projection itself.</summary>
    public Func<SessionScan, IEnumerable<SessionItem>>? SessionItems { get; set; }

    /// <summary>The table's <c>ConsumedWriteCapacityUnits</c> Sum per period, read when asked; null leaves the metric unscripted.</summary>
    public Func<IEnumerable<CapacityPeriod>>? WriteCapacity { get; set; }

    /// <summary>How many <c>describe-tasks</c> reads have been answered, which moves <see cref="TaskSets"/> on.</summary>
    public int TasksDescribed { get; private set; }

    /// <summary>Each task a <c>stop-task</c> stopped, by id, with the reason it gave.</summary>
    public IReadOnlyList<(string TaskId, string Reason)> Stopped => stopped;

    /// <summary>Each desired count an <c>update-service</c> set, in order.</summary>
    public IReadOnlyList<int> ScaledTo => scaledTo;

    /// <summary>How many <c>ecs wait services-stable</c> calls were answered.</summary>
    public int StableWaits { get; private set; }

    /// <summary>These lines, whatever the read asked for.</summary>
    public CellAnswers WithLines(params IEnumerable<CellLine> lines)
    {
        Lines = _ => lines;
        return this;
    }

    /// <summary>One set of tasks, answered by every read.</summary>
    public CellAnswers WithTasks(params IEnumerable<CellTask> tasks)
    {
        TaskSets = [[.. tasks]];
        return this;
    }

    public CellAnswers WithService(CellService service)
    {
        Service = () => service;
        return this;
    }

    public CellAnswers WithRegistry(JsonNode registry)
    {
        Registry = () => registry;
        return this;
    }

    public CellAnswers WithSessionItems(params IEnumerable<SessionItem> items)
    {
        SessionItems = _ => items;
        return this;
    }

    public CellAnswers WithWriteCapacity(params IEnumerable<CapacityPeriod> periods)
    {
        WriteCapacity = () => periods;
        return this;
    }

    /// <summary>A recording runner that answers <c>aws</c> here and every other program by <paramref name="others"/>, or as unscripted when none is given.</summary>
    public RecordedRunner Runner(Func<Command, CommandResult>? others = null) =>
        RecordedRunner.WithExits(command => command.Program == "aws" ? Answer(command) : others is null ? Unscripted(command) : others(command));

    /// <summary>The answer to one <c>aws</c> command, or the unscripted failure when nothing here answers it.</summary>
    public CommandResult Answer(Command command)
    {
        AwsCall call = AwsCall.Parse(command);
        string? output = (call.Service, call.Operation) switch
        {
            ("logs", "filter-log-events") => Lines is { } lines ? LogEvents(lines(Query(call))) : null,
            ("ecs", "list-tasks") => TaskSets is not null ? ListTasks() : null,
            ("ecs", "describe-tasks") => TaskSets is not null ? DescribeTasks(call.Values("--tasks")) : null,
            ("ecs", "stop-task") => TaskSets is not null ? StopTask(call.Value("--task"), call.Value("--reason")) : null,
            ("ecs", "describe-services") => Service is { } service ? DescribeServices(service()) : null,
            ("ecs", "update-service") => Service is not null ? UpdateService(call) : null,
            ("ecs", "wait") when call.Positionals is ["services-stable"] && Service is not null => StableWait(),
            ("s3", "cp") when call.Positionals is [string source, "-"] && source.EndsWith(RegistryObject, StringComparison.Ordinal) && Registry is { } registry => registry().ToJsonString(),
            ("dynamodb", "scan") => SessionItems is { } items ? Scan(call, items) : null,
            ("cloudwatch", "get-metric-statistics") => WriteCapacity is { } periods ? Datapoints(periods()) : null,
            _ => null,
        };
        return output is null ? Unscripted(command) : new CommandResult(0, output);
    }

    /// <summary>An exit the command does not accept, so the recording runner fails it as the process runner fails a CLI error.</summary>
    public static CommandResult Unscripted(Command command) =>
        new(command.AcceptedExits.Contains(UnscriptedExit) ? Enumerable.Range(1, 254).First(exit => !command.AcceptedExits.Contains(exit)) : UnscriptedExit, "");

    private static LogQuery Query(AwsCall call) => new(
        call.Value("--log-group-name"),
        call.Value("--log-stream-name-prefix"),
        DateTimeOffset.FromUnixTimeMilliseconds(long.Parse(call.Value("--start-time"), NumberStyles.None, CultureInfo.InvariantCulture)));

    /// <summary>https://docs.aws.amazon.com/cli/latest/reference/logs/filter-log-events.html: every event with its stream, its times and its message.</summary>
    private static string LogEvents(IEnumerable<CellLine> lines) => new JsonObject
    {
        ["events"] = new JsonArray([.. lines.Select((line, i) => (JsonNode)new JsonObject
        {
            ["logStreamName"] = line.Stream,
            ["timestamp"] = line.At.ToUnixTimeMilliseconds(),
            ["message"] = line.Message,
            ["ingestionTime"] = line.IngestedAt.ToUnixTimeMilliseconds(),
            ["eventId"] = i.ToString(CultureInfo.InvariantCulture),
        })]),
        ["searchedLogStreams"] = new JsonArray(),
    }.ToJsonString();

    private IReadOnlyList<CellTask> CurrentTasks => TaskSets![Math.Min(TasksDescribed, TaskSets.Count - 1)];

    private static string TaskArn(string id) => $"{Arns}:task/spa-poc/{id}";

    /// <summary>https://docs.aws.amazon.com/cli/latest/reference/ecs/list-tasks.html</summary>
    private string ListTasks() => new JsonObject
    {
        ["taskArns"] = new JsonArray([.. CurrentTasks.Where(task => task.Listed).Select(task => (JsonNode)TaskArn(task.Id))]),
    }.ToJsonString();

    /// <summary>
    /// https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeTasks.html: each task asked
    /// for under <c>tasks</c>, one with a failure under <c>failures</c>, and one left unanswered, or not
    /// in the set, in neither.
    /// </summary>
    private string DescribeTasks(IReadOnlyList<string> asked)
    {
        CellTask[] found = [.. asked.Select(id => CurrentTasks.FirstOrDefault(task => task.Id == id)).OfType<CellTask>().Where(task => !task.Unanswered)];
        TasksDescribed++;
        return new JsonObject
        {
            ["tasks"] = new JsonArray([.. found.Where(task => task.Failure is null).Select(task => (JsonNode)Described(task))]),
            ["failures"] = new JsonArray([.. found.Where(task => task.Failure is not null).Select(task => (JsonNode)new JsonObject
            {
                ["arn"] = TaskArn(task.Id),
                ["reason"] = task.Failure,
            })]),
        }.ToJsonString();
    }

    private static JsonObject Described(CellTask task)
    {
        JsonObject described = new()
        {
            ["taskArn"] = TaskArn(task.Id),
            ["lastStatus"] = task.LastStatus,
            ["desiredStatus"] = task.DesiredStatus,
        };
        if (task.Revision is { } revision)
        {
            described["taskDefinitionArn"] = $"{Arns}:task-definition/{revision}";
        }

        // The CLI v2 prints a timestamp in ISO 8601 with microseconds, as 2026-10-28T02:00:00.123000+00:00.
        foreach ((string name, DateTimeOffset? at) in new[] { ("startedAt", task.StartedAt), ("stoppedAt", task.StoppedAt) })
        {
            if (at is { } time)
            {
                described[name] = time.ToString("yyyy-MM-ddTHH:mm:ss.ffffffzzz", CultureInfo.InvariantCulture);
            }
        }

        if (task.Digest is { } digest)
        {
            // The gateway's container as infra/modules/cell/ecs.tf names it, written here and not taken from the reader, so a reader that looks for another name is seen.
            described["containers"] = new JsonArray(new JsonObject { ["name"] = "gateway", ["imageDigest"] = digest });
        }

        return described;
    }

    /// <summary>https://docs.aws.amazon.com/cli/latest/reference/ecs/stop-task.html</summary>
    private string StopTask(string id, string reason)
    {
        stopped.Add((id, reason));
        return new JsonObject { ["task"] = new JsonObject { ["taskArn"] = TaskArn(id), ["desiredStatus"] = "STOPPED", ["stoppedReason"] = reason } }.ToJsonString();
    }

    /// <summary>https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeServices.html: the service, or only <c>failures</c> when ECS does not find it.</summary>
    private static string DescribeServices(CellService service) => service.Found
        ? new JsonObject
        {
            ["services"] = new JsonArray(new JsonObject
            {
                ["serviceName"] = "gateway",
                ["desiredCount"] = service.DesiredCount,
                ["deployments"] = new JsonArray([.. service.Deployments.Select(deployment => (JsonNode)Deployment(deployment))]),
            }),
            ["failures"] = new JsonArray(),
        }.ToJsonString()
        : new JsonObject
        {
            ["services"] = new JsonArray(),
            ["failures"] = new JsonArray(new JsonObject { ["arn"] = $"{Arns}:service/spa-poc/gateway", ["reason"] = "MISSING" }),
        }.ToJsonString();

    /// <summary>https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_Deployment.html; a null rollout state is one ECS left out.</summary>
    private static JsonObject Deployment(CellDeployment deployment)
    {
        JsonObject written = new() { ["status"] = deployment.Status, ["runningCount"] = deployment.Running, ["desiredCount"] = deployment.Desired };
        if (deployment.RolloutState is { } rollout)
        {
            written["rolloutState"] = rollout;
        }

        return written;
    }

    /// <summary>https://docs.aws.amazon.com/cli/latest/reference/ecs/update-service.html</summary>
    private string UpdateService(AwsCall call)
    {
        int count = int.Parse(call.Value("--desired-count"), NumberStyles.None, CultureInfo.InvariantCulture);
        scaledTo.Add(count);
        return new JsonObject { ["service"] = new JsonObject { ["serviceName"] = "gateway", ["desiredCount"] = count } }.ToJsonString();
    }

    /// <summary>https://docs.aws.amazon.com/cli/latest/reference/ecs/wait/services-stable.html: a waiter prints nothing.</summary>
    private string StableWait()
    {
        StableWaits++;
        return "";
    }

    /// <summary>
    /// https://docs.aws.amazon.com/cli/latest/reference/dynamodb/scan.html: every item, or with the one
    /// filter the suite sends, <c>begins_with(pk, :ref)</c>, those whose key begins with the value given;
    /// with a projection, each item's projected attributes alone.
    /// </summary>
    private static string? Scan(AwsCall call, Func<SessionScan, IEnumerable<SessionItem>> answer)
    {
        string? prefix = null;
        if (call.Has("--filter-expression"))
        {
            if (call.Value("--filter-expression") != "begins_with(pk, :ref)")
            {
                return null;
            }

            prefix = JsonNode.Parse(call.Value("--expression-attribute-values"))![":ref"]!["S"]!.GetValue<string>();
        }

        SessionItem[] items = [.. answer(new SessionScan(call.Value("--table-name"), prefix))];
        SessionItem[] matched = [.. items.Where(item => prefix is null || item.Pk.StartsWith(prefix, StringComparison.Ordinal))];

        string[]? projected = null;
        if (call.Has("--projection-expression"))
        {
            JsonNode? names = call.Has("--expression-attribute-names") ? JsonNode.Parse(call.Value("--expression-attribute-names")) : null;
            projected = [.. call.Value("--projection-expression").Split(',', StringSplitOptions.TrimEntries)
                .Select(name => name.StartsWith('#') ? names?[name]?.GetValue<string>() ?? name : name)];
        }

        return new JsonObject
        {
            ["Items"] = new JsonArray([.. matched.Select(item => (JsonNode)Item(item, projected))]),
            ["Count"] = matched.Length,
            ["ScannedCount"] = items.Length,
        }.ToJsonString();
    }

    private static JsonObject Item(SessionItem item, string[]? projected)
    {
        JsonObject written = [];
        foreach ((string name, object value) in new[] { new KeyValuePair<string, object>("pk", item.Pk) }.Concat(item.Attributes))
        {
            if (projected is null || projected.Contains(name, StringComparer.Ordinal))
            {
                written[name] = AttributeValue(value);
            }
        }

        return written;
    }

    /// <summary>A value in DynamoDB's typed JSON (https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_AttributeValue.html); a binary prints in base64.</summary>
    private static JsonObject AttributeValue(object value) => value switch
    {
        string text => new JsonObject { ["S"] = text },
        byte[] bytes => new JsonObject { ["B"] = Convert.ToBase64String(bytes) },
        bool flag => new JsonObject { ["BOOL"] = flag },
        int or long => new JsonObject { ["N"] = Convert.ToString(value, CultureInfo.InvariantCulture) },
        IEnumerable<object> list => new JsonObject { ["L"] = new JsonArray([.. list.Select(each => (JsonNode)AttributeValue(each))]) },
        _ => throw new ArgumentException($"no DynamoDB type here for a {value.GetType().Name}", nameof(value)),
    };

    /// <summary>https://docs.aws.amazon.com/cli/latest/reference/cloudwatch/get-metric-statistics.html</summary>
    private static string Datapoints(IEnumerable<CapacityPeriod> periods) => new JsonObject
    {
        ["Label"] = "ConsumedWriteCapacityUnits",
        ["Datapoints"] = new JsonArray([.. periods.Select(period => (JsonNode)new JsonObject
        {
            ["Timestamp"] = period.Start.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture),
            ["Sum"] = period.Sum,
            ["Unit"] = "Count",
        })]),
    }.ToJsonString();

    /// <summary>
    /// An <c>aws</c> argv read by its words and its named flags: the service and operation, the words
    /// after them up to the first flag, and each <c>--flag</c> with the words that follow it up to the
    /// next, so no answer depends on where a flag stands.
    /// </summary>
    private sealed class AwsCall
    {
        private readonly Dictionary<string, List<string>> flags = new(StringComparer.Ordinal);

        private AwsCall(string service, string operation, IReadOnlyList<string> positionals)
        {
            Service = service;
            Operation = operation;
            Positionals = positionals;
        }

        public string Service { get; }

        public string Operation { get; }

        public IReadOnlyList<string> Positionals { get; }

        public static AwsCall Parse(Command command)
        {
            IReadOnlyList<string> words = command.Arguments;
            int first = Enumerable.Range(0, words.Count).FirstOrDefault(i => words[i].StartsWith("--", StringComparison.Ordinal), words.Count);
            AwsCall call = new(words.Count > 0 ? words[0] : "", words.Count > 1 ? words[1] : "", [.. words.Take(first).Skip(2)]);
            List<string>? values = null;
            for (int i = first; i < words.Count; i++)
            {
                if (words[i].StartsWith("--", StringComparison.Ordinal))
                {
                    values = [];
                    call.flags[words[i]] = values;
                }
                else
                {
                    values!.Add(words[i]);
                }
            }

            return call;
        }

        public bool Has(string flag) => flags.ContainsKey(flag);

        public IReadOnlyList<string> Values(string flag) => flags.TryGetValue(flag, out List<string>? values) ? values : [];

        public string Value(string flag) => Values(flag) is [string value] ? value : throw new InvalidOperationException($"the recorded call gave {flag} no single value");
    }
}

/// <summary>What a <c>logs filter-log-events</c> asked for: the log group, the stream prefix and the start time.</summary>
internal sealed record LogQuery(string LogGroup, string StreamPrefix, DateTimeOffset StartTime);

/// <summary>
/// One line in the cell's log group: its stream, when it was written (the event's timestamp), its message
/// as written, and when CloudWatch ingested it, three seconds later unless given.
/// </summary>
internal sealed record CellLine(string Stream, DateTimeOffset At, string Message)
{
    /// <summary>How long after its timestamp a line is ingested unless <see cref="Ingested"/> says.</summary>
    public static readonly TimeSpan Delivery = TimeSpan.FromSeconds(3);

    public DateTimeOffset? Ingested { get; init; }

    public DateTimeOffset IngestedAt => Ingested ?? At + Delivery;

    /// <summary>
    /// A line the gateway container of <paramref name="task"/> wrote, on its stream: the awslogs driver's
    /// <c>prefix/container/task-id</c> with infra/modules/cell/ecs.tf's prefix and container, written here
    /// and not taken from the reader.
    /// </summary>
    public static CellLine OnTask(string task, DateTimeOffset at, JsonObject message) => new("gateway/gateway/" + task, at, message.ToJsonString());

    /// <summary>A line the gateway wrote, as its JSON element.</summary>
    public static CellLine OnTask(string task, DateTimeOffset at, JsonElement message) => new("gateway/gateway/" + task, at, message.GetRawText());
}

/// <summary>
/// One of the gateway service's tasks: its id, statuses, times, gateway image digest and task definition
/// as family:revision. <see cref="Listed"/> false keeps it out of <c>list-tasks</c>; <see cref="Failure"/>
/// answers it under <c>failures</c> with that reason, and <see cref="Unanswered"/> in neither (#1142).
/// </summary>
internal sealed record CellTask(string Id, string LastStatus = "RUNNING", string DesiredStatus = "RUNNING")
{
    public DateTimeOffset? StartedAt { get; init; }

    public DateTimeOffset? StoppedAt { get; init; }

    public string? Digest { get; init; }

    public string? Revision { get; init; }

    public bool Listed { get; init; } = true;

    public string? Failure { get; init; }

    public bool Unanswered { get; init; }

    /// <summary>A running task as F-07 compares it.</summary>
    public static CellTask Running(RunningTask task) => new(task.TaskId) { Revision = task.Revision, StartedAt = task.StartedAt };
}

/// <summary>The gateway service: its desired count and its deployments, or, when not <see cref="Found"/>, one ECS answers only under <c>failures</c>.</summary>
internal sealed record CellService(int DesiredCount, IReadOnlyList<CellDeployment> Deployments)
{
    public bool Found { get; init; } = true;

    /// <summary>A service ECS does not find.</summary>
    public static CellService Missing => new(0, []) { Found = false };

    /// <summary>A service steady at <paramref name="tasks"/>: one PRIMARY deployment, COMPLETED, running what it desires.</summary>
    public static CellService Steady(int tasks) => new(tasks, [new CellDeployment("PRIMARY", "COMPLETED", tasks, tasks)]);

    /// <summary>A service with these deployments, desiring what its PRIMARY desires.</summary>
    public static CellService With(params CellDeployment[] deployments) =>
        new(deployments.FirstOrDefault(deployment => deployment.Status == "PRIMARY")?.Desired ?? 0, deployments);
}

/// <summary>One deployment of the service; a null rollout state is one ECS left out.</summary>
internal sealed record CellDeployment(string Status, string? RolloutState, int Running, int Desired);

/// <summary>What a <c>dynamodb scan</c> asked for: the table, and the key prefix its <c>begins_with(pk, :ref)</c> filter names, if any.</summary>
internal sealed record SessionScan(string Table, string? KeyPrefix);

/// <summary>A session table item: its key and its other attributes, each a string, binary, number, Boolean or list.</summary>
internal sealed record SessionItem(string Pk)
{
    public IReadOnlyDictionary<string, object> Attributes { get; init; } = new Dictionary<string, object>();
}
