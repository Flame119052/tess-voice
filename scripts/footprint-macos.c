/*
 * footprint-macos.c — Minimal macOS whole-process-group physical footprint sampler.
 *
 * Build:
 *   cc -O2 -Wall -Wextra -o footprint-macos scripts/footprint-macos.c
 *
 * Measures ri_phys_footprint, ri_lifetime_max_phys_footprint, and secondary
 * ri_resident_size (RSS) via proc_pid_rusage(RUSAGE_INFO_V4).
 *
 * Discovers:
 *   - root PID
 *   - recursive ppid descendants (child)
 *   - same-pgid processes (pgid)
 *   - same-coalition processes via PROC_PIDCOALITIONINFO (coalition) when
 *     enabled and available, capturing WKWebView XPC services whose ppid is 1.
 *
 * Privacy boundary: never reads process arguments, environment variables,
 * transcripts, recordings, or full directory paths. Emits only sanitized
 * executable basename, role, PID/PPID, match reason, and memory metrics.
 */

#if !defined(__APPLE__) || !defined(__MACH__)
#error "footprint-macos.c must be compiled on macOS (Darwin)"
#endif

#include <errno.h>
#include <inttypes.h>
#include <libproc.h>
#include <limits.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc_info.h>
#include <sys/resource.h>
#include <time.h>
#include <unistd.h>

#define MATCH_NONE      0
#define MATCH_COALITION 1
#define MATCH_PGID      2
#define MATCH_CHILD     3
#define MATCH_ROOT      4

#define MAX_PIDS_CAP    65536
#define NAME_BUF_SIZE   256

static volatile sig_atomic_t g_stop = 0;

typedef struct {
    pid_t pid;
    pid_t ppid;
    pid_t pgid;
    uint64_t jetsam_coalition;
    uint64_t resource_coalition;
    int match_level;
    char name[NAME_BUF_SIZE];
} ProcEntry;

typedef struct {
    pid_t root_pid;
    long interval_ms;
    long duration_ms;
    bool include_coalition;
} Options;

static void handle_signal(int sig) {
    (void)sig;
    g_stop = 1;
}

static void install_signal_handlers(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = handle_signal;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);
}

static uint64_t monotonic_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
        return 0;
    }
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static void sleep_ms_interruptible(long ms) {
    if (ms <= 0 || g_stop) {
        return;
    }
    struct timespec req;
    req.tv_sec = ms / 1000L;
    req.tv_nsec = (ms % 1000L) * 1000000L;
    struct timespec rem;
    while (!g_stop && nanosleep(&req, &rem) == -1 && errno == EINTR) {
        req = rem;
    }
}

static void sanitize_basename(const char *raw, char *out, size_t out_size) {
    if (out_size == 0) {
        return;
    }
    out[0] = '\0';
    if (raw == NULL || raw[0] == '\0') {
        snprintf(out, out_size, "unknown");
        return;
    }

    /* Walk from the end to skip trailing slashes and extract basename only. */
    size_t len = strlen(raw);
    while (len > 0 && raw[len - 1] == '/') {
        len--;
    }
    size_t start = len;
    while (start > 0 && raw[start - 1] != '/') {
        start--;
    }

    /* Guard against a bare /Users/<name> or /home/<name> leaking a username. */
    if (start > 0) {
        size_t dir_len = start;
        if ((dir_len == 7 && strncmp(raw, "/Users/", 7) == 0) ||
            (dir_len == 6 && strncmp(raw, "/home/", 6) == 0)) {
            snprintf(out, out_size, "unknown");
            return;
        }
    }

    size_t w = 0;
    for (size_t i = start; i < len && w + 1 < out_size; i++) {
        unsigned char c = (unsigned char)raw[i];
        if (c < 0x20 || c == 0x7f) {
            continue;
        }
        out[w++] = (char)c;
    }
    out[w] = '\0';

    if (w == 0) {
        snprintf(out, out_size, "unknown");
    }
}

static bool str_contains_ci(const char *haystack, const char *needle) {
    if (haystack == NULL || needle == NULL || needle[0] == '\0') {
        return false;
    }
    size_t nlen = strlen(needle);
    for (const char *h = haystack; *h != '\0'; h++) {
        size_t i = 0;
        while (i < nlen && h[i] != '\0') {
            unsigned char ch = (unsigned char)h[i];
            unsigned char cn = (unsigned char)needle[i];
            if (ch >= 'A' && ch <= 'Z') {
                ch = (unsigned char)(ch - 'A' + 'a');
            }
            if (cn >= 'A' && cn <= 'Z') {
                cn = (unsigned char)(cn - 'A' + 'a');
            }
            if (ch != cn) {
                break;
            }
            i++;
        }
        if (i == nlen) {
            return true;
        }
    }
    return false;
}

static bool is_node_name(const char *name) {
    if (name == NULL) {
        return false;
    }
    if (str_contains_ci(name, "worker")) {
        return true;
    }
    if ((name[0] == 'n' || name[0] == 'N') &&
        (name[1] == 'o' || name[1] == 'O') &&
        (name[2] == 'd' || name[2] == 'D') &&
        (name[3] == 'e' || name[3] == 'E')) {
        char next = name[4];
        if (next == '\0' || next == '-' || next == '_' || next == '.' || next == ' ') {
            return true;
        }
    }
    return false;
}

static const char *classify_role(const char *name, bool is_root) {
    if (is_root) {
        return "host";
    }
    if (str_contains_ci(name, "webkit.webcontent")) {
        return "webkit-content";
    }
    if (str_contains_ci(name, "webkit.networking")) {
        return "webkit-networking";
    }
    if (str_contains_ci(name, "webkit.gpu")) {
        return "webkit-gpu";
    }
    if (str_contains_ci(name, "webkit")) {
        return "webkit-other";
    }
    if (is_node_name(name)) {
        return "node-worker";
    }
    if (str_contains_ci(name, "helper") ||
        str_contains_ci(name, "shortcut") ||
        str_contains_ci(name, "accessibility") ||
        str_contains_ci(name, "hotkey")) {
        return "helper";
    }
    return "child";
}

static const char *match_reason_str(int level) {
    switch (level) {
        case MATCH_ROOT:      return "root";
        case MATCH_CHILD:     return "child";
        case MATCH_PGID:      return "pgid";
        case MATCH_COALITION: return "coalition";
        default:              return "none";
    }
}

static void fprint_json_string(FILE *fp, const char *s) {
    fputc('"', fp);
    if (s != NULL) {
        for (const unsigned char *p = (const unsigned char *)s; *p != '\0'; p++) {
            switch (*p) {
                case '"':  fputs("\\\"", fp); break;
                case '\\': fputs("\\\\", fp); break;
                case '\b': fputs("\\b", fp);  break;
                case '\f': fputs("\\f", fp);  break;
                case '\n': fputs("\\n", fp);  break;
                case '\r': fputs("\\r", fp);  break;
                case '\t': fputs("\\t", fp);  break;
                default:
                    if (*p < 0x20 || *p == 0x7f) {
                        fprintf(fp, "\\u%04x", (unsigned int)*p);
                    } else {
                        fputc((int)*p, fp);
                    }
                    break;
            }
        }
    }
    fputc('"', fp);
}

static int compare_pids(const void *a, const void *b) {
    pid_t pa = *(const pid_t *)a;
    pid_t pb = *(const pid_t *)b;
    return (pa > pb) - (pa < pb);
}

static int find_entry_index(const ProcEntry *entries, size_t count, pid_t pid) {
    size_t lo = 0;
    size_t hi = count;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        if (entries[mid].pid == pid) {
            return (int)mid;
        }
        if (entries[mid].pid < pid) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return -1;
}

static bool query_coalition_ids(pid_t pid, uint64_t *jetsam_out, uint64_t *resource_out) {
    *jetsam_out = 0;
    *resource_out = 0;
#ifdef PROC_PIDCOALITIONINFO
    struct proc_pidcoalitioninfo ci;
    memset(&ci, 0, sizeof(ci));
    int ret = proc_pidinfo(pid, PROC_PIDCOALITIONINFO, 0, &ci, (int)sizeof(ci));
    if (ret == (int)sizeof(ci)) {
#ifdef COALITION_TYPE_JETSAM
        *jetsam_out = ci.coalition_id[COALITION_TYPE_JETSAM];
#endif
#ifdef COALITION_TYPE_RESOURCE
        *resource_out = ci.coalition_id[COALITION_TYPE_RESOURCE];
#endif
        return (*jetsam_out != 0 || *resource_out != 0);
    }
#else
    (void)pid;
#endif
    return false;
}

static bool read_process_name(pid_t pid, const char *comm_fallback, char *out, size_t out_size) {
    char pathbuf[PROC_PIDPATHINFO_MAXSIZE];
    memset(pathbuf, 0, sizeof(pathbuf));
    int len = proc_pidpath(pid, pathbuf, (uint32_t)sizeof(pathbuf));
    if (len > 0) {
        sanitize_basename(pathbuf, out, out_size);
        return true;
    }
    sanitize_basename(comm_fallback, out, out_size);
    return false;
}

static int collect_sample(const Options *opts, uint64_t elapsed_ms, bool *root_found_out) {
    *root_found_out = false;

    /* Darwin proc_listallpids() returns a PID count while taking buffersize in bytes. */
    int est_count = proc_listallpids(NULL, 0);
    if (est_count <= 0) {
        return -1;
    }

    size_t cap = (size_t)est_count + 128;
    if (cap < 256) {
        cap = 256;
    }
    if (cap > MAX_PIDS_CAP) {
        cap = MAX_PIDS_CAP;
    }

    pid_t *pids = (pid_t *)calloc(cap, sizeof(pid_t));
    if (pids == NULL) {
        return -1;
    }

    int got_count = proc_listallpids(pids, (int)(cap * sizeof(pid_t)));
    if (got_count <= 0) {
        free(pids);
        return -1;
    }

    size_t raw_count = (size_t)got_count > cap ? cap : (size_t)got_count;
    qsort(pids, raw_count, sizeof(pid_t), compare_pids);

    /* Deduplicate sorted PID list. */
    size_t pid_count = 0;
    for (size_t i = 0; i < raw_count; i++) {
        if (pids[i] <= 0) {
            continue;
        }
        if (pid_count == 0 || pids[i] != pids[pid_count - 1]) {
            pids[pid_count++] = pids[i];
        }
    }

    ProcEntry *entries = (ProcEntry *)calloc(pid_count, sizeof(ProcEntry));
    if (entries == NULL) {
        free(pids);
        return -1;
    }

    size_t entry_count = 0;
    int root_idx = -1;
    for (size_t i = 0; i < pid_count; i++) {
        struct proc_bsdinfo bsd;
        memset(&bsd, 0, sizeof(bsd));
        int ret = proc_pidinfo(pids[i], PROC_PIDTBSDINFO, 0, &bsd, (int)sizeof(bsd));
        if (ret != (int)sizeof(bsd)) {
            continue;
        }
        ProcEntry *e = &entries[entry_count];
        e->pid = pids[i];
        e->ppid = (pid_t)bsd.pbi_ppid;
        e->pgid = (pid_t)bsd.pbi_pgid;
        e->jetsam_coalition = 0;
        e->resource_coalition = 0;
        e->match_level = MATCH_NONE;

        char comm[sizeof(bsd.pbi_comm) + 1];
        memcpy(comm, bsd.pbi_comm, sizeof(bsd.pbi_comm));
        comm[sizeof(bsd.pbi_comm)] = '\0';
        sanitize_basename(comm, e->name, sizeof(e->name));

        if (e->pid == opts->root_pid) {
            root_idx = (int)entry_count;
        }
        entry_count++;
    }
    free(pids);

    if (root_idx < 0) {
        free(entries);
        return 0;
    }

    *root_found_out = true;
    entries[root_idx].match_level = MATCH_ROOT;
    pid_t root_pgid = entries[root_idx].pgid;

    bool coalition_available = false;
    uint64_t root_jetsam = 0;
    uint64_t root_resource = 0;
    if (opts->include_coalition) {
        coalition_available = query_coalition_ids(opts->root_pid, &root_jetsam, &root_resource);
        if (coalition_available) {
            entries[root_idx].jetsam_coalition = root_jetsam;
            entries[root_idx].resource_coalition = root_resource;
        }
    }

    /* 1. Recursive ppid descendants (child). */
    bool changed = true;
    for (size_t pass = 0; pass < entry_count && changed; pass++) {
        changed = false;
        for (size_t i = 0; i < entry_count; i++) {
            if (entries[i].match_level >= MATCH_CHILD) {
                continue;
            }
            if (entries[i].ppid <= 0) {
                continue;
            }
            int pidx = find_entry_index(entries, entry_count, entries[i].ppid);
            if (pidx >= 0 && entries[pidx].match_level >= MATCH_CHILD) {
                entries[i].match_level = MATCH_CHILD;
                changed = true;
            }
        }
    }

    /* 2. Same process group (pgid). Avoid sweeping PID 1's group. */
    if (root_pgid > 1) {
        for (size_t i = 0; i < entry_count; i++) {
            if (entries[i].pgid == root_pgid && entries[i].match_level < MATCH_PGID) {
                entries[i].match_level = MATCH_PGID;
            }
        }
    }

    /* 3. Same coalition (captures WKWebView XPC services whose ppid is 1). */
    if (opts->include_coalition && coalition_available) {
        for (size_t i = 0; i < entry_count; i++) {
            if (entries[i].match_level >= MATCH_COALITION) {
                continue;
            }
            uint64_t jid = 0;
            uint64_t rid = 0;
            if (!query_coalition_ids(entries[i].pid, &jid, &rid)) {
                continue;
            }
            /* Prefer jetsam coalition when non-zero; fall back to resource coalition. */
            bool match = false;
            if (root_jetsam != 0) {
                match = (jid == root_jetsam);
            } else if (root_resource != 0) {
                match = (rid == root_resource);
            }
            if (match) {
                entries[i].match_level = MATCH_COALITION;
            }
        }
    }

    /* Measure rusage for matched PIDs only (deduplicated by construction). */
    uint64_t total_phys = 0;
    uint64_t total_rss = 0;

    typedef struct {
        pid_t pid;
        pid_t ppid;
        int match_level;
        char name[NAME_BUF_SIZE];
        uint64_t phys_bytes;
        uint64_t max_phys_bytes;
        uint64_t rss_bytes;
    } SampleRow;

    SampleRow *rows = (SampleRow *)calloc(entry_count, sizeof(SampleRow));
    if (rows == NULL) {
        free(entries);
        return -1;
    }

    size_t row_count = 0;
    for (size_t i = 0; i < entry_count; i++) {
        if (entries[i].match_level == MATCH_NONE) {
            continue;
        }
        struct rusage_info_v4 ri;
        memset(&ri, 0, sizeof(ri));
        if (proc_pid_rusage(entries[i].pid, RUSAGE_INFO_V4, (rusage_info_t *)&ri) != 0) {
            continue;
        }

        SampleRow *r = &rows[row_count++];
        r->pid = entries[i].pid;
        r->ppid = entries[i].ppid;
        r->match_level = entries[i].match_level;
        read_process_name(entries[i].pid, entries[i].name, r->name, sizeof(r->name));
        r->phys_bytes = ri.ri_phys_footprint;
        r->max_phys_bytes = ri.ri_lifetime_max_phys_footprint;
        r->rss_bytes = ri.ri_resident_size;

        total_phys += r->phys_bytes;
        total_rss += r->rss_bytes;
    }
    free(entries);

    fprintf(stdout,
            "{\"elapsedMs\":%" PRIu64
            ",\"rootPid\":%ld"
            ",\"coalitionAvailable\":%s"
            ",\"totalPhysFootprintBytes\":%" PRIu64
            ",\"totalRssBytes\":%" PRIu64
            ",\"processes\":[",
            elapsed_ms,
            (long)opts->root_pid,
            coalition_available ? "true" : "false",
            total_phys,
            total_rss);

    for (size_t i = 0; i < row_count; i++) {
        const SampleRow *r = &rows[i];
        const char *role = classify_role(r->name, r->match_level == MATCH_ROOT);
        if (i > 0) {
            fputc(',', stdout);
        }
        fprintf(stdout, "{\"pid\":%ld,\"ppid\":%ld,\"role\":", (long)r->pid, (long)r->ppid);
        fprint_json_string(stdout, role);
        fputs(",\"name\":", stdout);
        fprint_json_string(stdout, r->name);
        fputs(",\"matchReason\":", stdout);
        fprint_json_string(stdout, match_reason_str(r->match_level));
        fprintf(stdout,
                ",\"physFootprintBytes\":%" PRIu64
                ",\"lifetimeMaxPhysFootprintBytes\":%" PRIu64
                ",\"rssBytes\":%" PRIu64 "}",
                r->phys_bytes,
                r->max_phys_bytes,
                r->rss_bytes);
    }

    fputs("]}\n", stdout);
    fflush(stdout);
    free(rows);
    return 0;
}

static bool parse_long_arg(const char *val, long *out) {
    if (val == NULL || val[0] == '\0') {
        return false;
    }
    errno = 0;
    char *end = NULL;
    long n = strtol(val, &end, 10);
    if (errno != 0 || end == val || *end != '\0') {
        return false;
    }
    *out = n;
    return true;
}

static void print_usage(FILE *fp) {
    fputs("Usage: footprint-macos --pid <rootPid> [--interval-ms <ms>] [--duration-ms <ms>] [--include-coalition|--no-coalition]\n"
          "  --pid <rootPid>        Target root process ID (required)\n"
          "  --interval-ms <ms>     Sample interval in ms (default 250, min 50)\n"
          "  --duration-ms <ms>     Total duration in ms (default 5000, 0 = single snapshot)\n"
          "  --include-coalition    Include processes sharing root coalition ID (default)\n"
          "  --no-coalition         Disable coalition discovery\n",
          fp);
}

static bool parse_args(int argc, char **argv, Options *opts) {
    opts->root_pid = -1;
    opts->interval_ms = 250;
    opts->duration_ms = 5000;
    opts->include_coalition = true;

    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (strcmp(arg, "--help") == 0 || strcmp(arg, "-h") == 0) {
            print_usage(stdout);
            exit(0);
        } else if (strcmp(arg, "--pid") == 0 && i + 1 < argc) {
            long n = 0;
            if (!parse_long_arg(argv[++i], &n) || n <= 0 || n > INT_MAX) {
                fprintf(stderr, "footprint-macos: invalid --pid value\n");
                return false;
            }
            opts->root_pid = (pid_t)n;
        } else if (strcmp(arg, "--interval-ms") == 0 && i + 1 < argc) {
            long n = 0;
            if (!parse_long_arg(argv[++i], &n) || n < 50) {
                fprintf(stderr, "footprint-macos: invalid --interval-ms value (min 50)\n");
                return false;
            }
            opts->interval_ms = n;
        } else if (strcmp(arg, "--duration-ms") == 0 && i + 1 < argc) {
            long n = 0;
            if (!parse_long_arg(argv[++i], &n) || n < 0) {
                fprintf(stderr, "footprint-macos: invalid --duration-ms value (min 0)\n");
                return false;
            }
            opts->duration_ms = n;
        } else if (strcmp(arg, "--include-coalition") == 0) {
            opts->include_coalition = true;
        } else if (strcmp(arg, "--no-coalition") == 0) {
            opts->include_coalition = false;
        } else {
            fprintf(stderr, "footprint-macos: unknown or incomplete option: %s\n", arg);
            return false;
        }
    }

    if (opts->root_pid <= 0) {
        fprintf(stderr, "footprint-macos: --pid <rootPid> is required\n");
        return false;
    }
    return true;
}

int main(int argc, char **argv) {
    Options opts;
    if (!parse_args(argc, argv, &opts)) {
        print_usage(stderr);
        return 2;
    }

    install_signal_handlers();

    uint64_t start_ms = monotonic_ms();
    uint64_t samples_emitted = 0;

    while (!g_stop) {
        uint64_t now_ms = monotonic_ms();
        uint64_t elapsed_ms = now_ms >= start_ms ? (now_ms - start_ms) : 0;

        bool root_found = false;
        if (collect_sample(&opts, elapsed_ms, &root_found) != 0) {
            fprintf(stderr, "footprint-macos: failed to collect sample (errno=%d)\n", errno);
            return 1;
        }

        if (!root_found) {
            if (samples_emitted == 0) {
                fprintf(stderr, "footprint-macos: root PID %ld not found or not accessible\n", (long)opts.root_pid);
                return 1;
            }
            break;
        }

        samples_emitted++;
        if (opts.duration_ms == 0) {
            break;
        }

        uint64_t after_ms = monotonic_ms();
        uint64_t total_elapsed = after_ms >= start_ms ? (after_ms - start_ms) : 0;
        if (total_elapsed >= (uint64_t)opts.duration_ms) {
            break;
        }

        uint64_t target_next = elapsed_ms + (uint64_t)opts.interval_ms;
        if (target_next > (uint64_t)opts.duration_ms) {
            target_next = (uint64_t)opts.duration_ms;
        }
        long wait_ms = (target_next > total_elapsed) ? (long)(target_next - total_elapsed) : 0;
        sleep_ms_interruptible(wait_ms);
    }

    return 0;
}
