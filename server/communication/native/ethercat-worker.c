/*
 * NGX EtherCAT Native Worker (Brand-Agnostic SOEM v2.0.1 Master)
 *
 * Cross-platform (Windows + Linux) native EtherCAT master subprocess for
 * AI SCADA SYSTEM BUILDER. Zero Python, zero PySOEM, zero vendor hardcoding.
 *
 * IPC protocol: newline-delimited JSON on stdin/stdout (1 request -> 1 reply).
 * Diagnostics go to stderr.
 *
 * Usage:
 *   ethercat-worker            (real SOEM hardware mode; auto-discovers Npcap on Windows)
 *   ethercat-worker --fixture  (deterministic in-process SOEM bus double for CI/testing)
 */

#include <ctype.h>
#include <errno.h>
#include <inttypes.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <winsock2.h>
#include <windows.h>
#include <mmsystem.h>
#include <process.h>
#include <io.h>
#include <fcntl.h>
#else
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <sys/file.h>
#include <time.h>
#include <unistd.h>
#endif

#include "soem/soem.h"

#define MAX_LINE_BYTES     65536
#define MAX_QUEUE_LEN      128
#define MAX_IOMAP_BYTES    4096
#define MAX_SDO_BYTES      128
#define MAX_VERIFIED_PDOS  512
#define CYCLIC_PERIOD_MS   10
#define BAD_WKC_LIMIT      5
#define HEARTBEAT_TIMEOUT_MS 5000
#define SDO_TIMEOUT_US     500000

/* =========================================================================
 * Platform abstraction: clocks, threads, locks, Windows Npcap auto-loader
 * ========================================================================= */

static double now_epoch_ms(void) {
#ifdef _WIN32
   FILETIME ft;
   ULARGE_INTEGER uli;
   GetSystemTimeAsFileTime(&ft);
   uli.LowPart = ft.dwLowDateTime;
   uli.HighPart = ft.dwHighDateTime;
   /* Windows epoch (1601) to Unix epoch (1970) in 100ns ticks */
   return (double)((uli.QuadPart - 116444736000000000ULL) / 10000ULL);
#else
   struct timespec ts;
   clock_gettime(CLOCK_REALTIME, &ts);
   return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
#endif
}

static uint64_t now_mono_ms(void) {
#ifdef _WIN32
   static LARGE_INTEGER freq = {0};
   LARGE_INTEGER ctr;
   if (freq.QuadPart == 0) QueryPerformanceFrequency(&freq);
   QueryPerformanceCounter(&ctr);
   return (uint64_t)((ctr.QuadPart * 1000ULL) / (uint64_t)freq.QuadPart);
#else
   struct timespec ts;
   clock_gettime(CLOCK_MONOTONIC, &ts);
   return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000ULL);
#endif
}

static void sleep_ms(unsigned int ms) {
#ifdef _WIN32
   Sleep(ms);
#else
   struct timespec ts;
   ts.tv_sec = ms / 1000;
   ts.tv_nsec = (long)(ms % 1000) * 1000000L;
   nanosleep(&ts, NULL);
#endif
}

#ifdef _WIN32
static bool ensure_npcap_loaded(char *err, size_t err_len) {
   static int checked = 0;
   if (checked > 0) return true;
   /* Modern Npcap installs to System32\Npcap even without WinPcap-compatible mode. */
   char sysdir[MAX_PATH];
   UINT n = GetSystemDirectoryA(sysdir, sizeof(sysdir));
   if (n > 0 && n + 7 < sizeof(sysdir)) {
      char npcap_dir[MAX_PATH];
      snprintf(npcap_dir, sizeof(npcap_dir), "%s\\Npcap", sysdir);
      SetDllDirectoryA(npcap_dir);
   }
   HMODULE h = LoadLibraryA("wpcap.dll");
   if (!h) {
      snprintf(err, err_len,
               "Npcap packet driver (wpcap.dll) is required on Windows for physical EtherCAT interfaces. "
               "Install Npcap from https://npcap.com and retry.");
      return false;
   }
   checked = 1;
   return true;
}
#else
static bool ensure_npcap_loaded(char *err, size_t err_len) {
   (void)err;
   (void)err_len;
   return true;
}
#endif

/* Simple FNV-1a 64-bit hex hash for temp lock filenames */
static void hash_name_hex(const char *s, char out[17]) {
   uint64_t h = 14695981039346656037ULL;
   for (; *s; s++) {
      h ^= (uint8_t)*s;
      h *= 1099511628211ULL;
   }
   snprintf(out, 17, "%016" PRIx64, h);
}

#ifdef _WIN32
typedef HANDLE iface_lock_t;
#define IFACE_LOCK_INVALID INVALID_HANDLE_VALUE

static iface_lock_t claim_interface_lock(const char *ifname, char *err, size_t err_len) {
   char tmpdir[MAX_PATH];
   char hash[17];
   char path[MAX_PATH];
   if (!GetTempPathA(sizeof(tmpdir), tmpdir)) {
      snprintf(err, err_len, "Cannot resolve system temp directory");
      return IFACE_LOCK_INVALID;
   }
   hash_name_hex(ifname, hash);
   snprintf(path, sizeof(path), "%sngx-ethercat-%s.lock", tmpdir, hash);
   HANDLE h = CreateFileA(path, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
   if (h == INVALID_HANDLE_VALUE) {
      snprintf(err, err_len, "Another EtherCAT worker owns this interface");
      return IFACE_LOCK_INVALID;
   }
   return h;
}

static void release_interface_lock(iface_lock_t *lk) {
   if (*lk != IFACE_LOCK_INVALID) {
      CloseHandle(*lk);
      *lk = IFACE_LOCK_INVALID;
   }
}
#else
typedef int iface_lock_t;
#define IFACE_LOCK_INVALID (-1)

static iface_lock_t claim_interface_lock(const char *ifname, char *err, size_t err_len) {
   const char *tmp = getenv("TMPDIR");
   if (!tmp || !*tmp) tmp = "/tmp";
   char hash[17];
   char path[512];
   hash_name_hex(ifname, hash);
   snprintf(path, sizeof(path), "%s/ngx-ethercat-%s.lock", tmp, hash);
   int fd = open(path, O_CREAT | O_RDWR, 0600);
   if (fd < 0) {
      snprintf(err, err_len, "Cannot create interface lock file");
      return IFACE_LOCK_INVALID;
   }
   if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
      close(fd);
      snprintf(err, err_len, "Another EtherCAT worker owns this interface");
      return IFACE_LOCK_INVALID;
   }
   return fd;
}

static void release_interface_lock(iface_lock_t *lk) {
   if (*lk >= 0) {
      flock(*lk, LOCK_UN);
      close(*lk);
      *lk = IFACE_LOCK_INVALID;
   }
}
#endif

/* =========================================================================
 * Minimal dynamic string builder & JSON helpers
 * ========================================================================= */

typedef struct {
   char *buf;
   size_t len;
   size_t cap;
   bool oom;
} sbuf_t;

static void sb_init(sbuf_t *sb) {
   sb->cap = 1024;
   sb->buf = (char *)malloc(sb->cap);
   sb->len = 0;
   sb->oom = (sb->buf == NULL);
   if (sb->buf) sb->buf[0] = '\0';
}

static void sb_free(sbuf_t *sb) {
   free(sb->buf);
   sb->buf = NULL;
   sb->len = sb->cap = 0;
}

static void sb_reserve(sbuf_t *sb, size_t extra) {
   if (sb->oom) return;
   if (sb->len + extra + 1 <= sb->cap) return;
   size_t ncap = sb->cap ? sb->cap : 1024;
   while (ncap < sb->len + extra + 1) ncap *= 2;
   char *nb = (char *)realloc(sb->buf, ncap);
   if (!nb) {
      sb->oom = true;
      return;
   }
   sb->buf = nb;
   sb->cap = ncap;
}

static void sb_append_n(sbuf_t *sb, const char *s, size_t n) {
   sb_reserve(sb, n);
   if (sb->oom) return;
   memcpy(sb->buf + sb->len, s, n);
   sb->len += n;
   sb->buf[sb->len] = '\0';
}

static void sb_append(sbuf_t *sb, const char *s) {
   sb_append_n(sb, s, strlen(s));
}

static void sb_append_json_str(sbuf_t *sb, const char *s) {
   sb_append_n(sb, "\"", 1);
   if (s) {
      for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
         char esc[8];
         switch (*p) {
            case '"':  sb_append_n(sb, "\\\"", 2); break;
            case '\\': sb_append_n(sb, "\\\\", 2); break;
            case '\b': sb_append_n(sb, "\\b", 2); break;
            case '\f': sb_append_n(sb, "\\f", 2); break;
            case '\n': sb_append_n(sb, "\\n", 2); break;
            case '\r': sb_append_n(sb, "\\r", 2); break;
            case '\t': sb_append_n(sb, "\\t", 2); break;
            default:
               if (*p < 0x20) {
                  snprintf(esc, sizeof(esc), "\\u%04x", *p);
                  sb_append(sb, esc);
               } else {
                  sb_append_n(sb, (const char *)p, 1);
               }
               break;
         }
      }
   }
   sb_append_n(sb, "\"", 1);
}

static void sb_append_hex(sbuf_t *sb, const uint8_t *data, size_t len) {
   static const char hex[] = "0123456789abcdef";
   sb_reserve(sb, len * 2);
   if (sb->oom) return;
   for (size_t i = 0; i < len; i++) {
      sb->buf[sb->len++] = hex[data[i] >> 4];
      sb->buf[sb->len++] = hex[data[i] & 0x0F];
   }
   sb->buf[sb->len] = '\0';
}

/* =========================================================================
 * Strict minimal JSON request parser for the worker IPC envelope
 * ========================================================================= */

typedef struct {
   int64_t id;
   bool has_id;
   double deadline;
   bool has_deadline;
   char op[32];
   char interface_name[256];
   bool has_interface;
   int position;
   bool has_position;
   uint32_t vendor_id;
   bool has_vendor_id;
   uint32_t product_code;
   bool has_product_code;
   uint32_t revision;
   bool has_revision;
   char hex[MAX_SDO_BYTES * 2 + 4];
   bool has_hex;
   /* fields object */
   bool has_fields;
   char area[16];
   int index;
   bool has_index;
   int subindex;
   bool has_subindex;
   int bit_offset;
   bool has_bit_offset;
   char wire_type[16];
} request_t;

static const char *skip_ws(const char *p) {
   while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
   return p;
}

static const char *parse_json_string(const char *p, char *out, size_t out_cap) {
   p = skip_ws(p);
   if (*p != '"') return NULL;
   p++;
   size_t len = 0;
   while (*p && *p != '"') {
      unsigned char c = (unsigned char)*p++;
      if (c == '\\') {
         if (!*p) return NULL;
         char e = *p++;
         switch (e) {
            case '"':  c = '"'; break;
            case '\\': c = '\\'; break;
            case '/':  c = '/'; break;
            case 'b':  c = '\b'; break;
            case 'f':  c = '\f'; break;
            case 'n':  c = '\n'; break;
            case 'r':  c = '\r'; break;
            case 't':  c = '\t'; break;
            case 'u': {
               unsigned int code = 0;
               for (int i = 0; i < 4; i++) {
                  if (!isxdigit((unsigned char)p[i])) return NULL;
                  char h = p[i];
                  code = (code << 4) | (unsigned int)(isdigit((unsigned char)h) ? h - '0' : tolower((unsigned char)h) - 'a' + 10);
               }
               p += 4;
               c = (code < 0x80) ? (unsigned char)code : '?';
               break;
            }
            default: return NULL;
         }
      }
      if (out && len + 1 < out_cap) out[len++] = (char)c;
   }
   if (*p != '"') return NULL;
   if (out && out_cap > 0) out[len] = '\0';
   return p + 1;
}

static const char *skip_json_value(const char *p);

static const char *skip_json_array(const char *p) {
   p = skip_ws(p);
   if (*p != '[') return NULL;
   p = skip_ws(p + 1);
   if (*p == ']') return p + 1;
   while (*p) {
      p = skip_json_value(p);
      if (!p) return NULL;
      p = skip_ws(p);
      if (*p == ']') return p + 1;
      if (*p != ',') return NULL;
      p = skip_ws(p + 1);
   }
   return NULL;
}

static const char *skip_json_object(const char *p) {
   p = skip_ws(p);
   if (*p != '{') return NULL;
   p = skip_ws(p + 1);
   if (*p == '}') return p + 1;
   while (*p) {
      p = parse_json_string(p, NULL, 0);
      if (!p) return NULL;
      p = skip_ws(p);
      if (*p != ':') return NULL;
      p = skip_json_value(p + 1);
      if (!p) return NULL;
      p = skip_ws(p);
      if (*p == '}') return p + 1;
      if (*p != ',') return NULL;
      p = skip_ws(p + 1);
   }
   return NULL;
}

static const char *parse_json_number(const char *p, double *out) {
   p = skip_ws(p);
   char *end = NULL;
   errno = 0;
   double v = strtod(p, &end);
   if (end == p || errno == ERANGE) return NULL;
   if (out) *out = v;
   return end;
}

static const char *skip_json_value(const char *p) {
   p = skip_ws(p);
   if (*p == '"') return parse_json_string(p, NULL, 0);
   if (*p == '{') return skip_json_object(p);
   if (*p == '[') return skip_json_array(p);
   if (strncmp(p, "true", 4) == 0) return p + 4;
   if (strncmp(p, "false", 5) == 0) return p + 5;
   if (strncmp(p, "null", 4) == 0) return p + 4;
   return parse_json_number(p, NULL);
}

static const char *parse_fields_object(const char *p, request_t *req) {
   p = skip_ws(p);
   if (strncmp(p, "null", 4) == 0) return p + 4;
   if (*p != '{') return NULL;
   req->has_fields = true;
   p = skip_ws(p + 1);
   if (*p == '}') return p + 1;
   while (*p) {
      char key[64];
      p = parse_json_string(p, key, sizeof(key));
      if (!p) return NULL;
      p = skip_ws(p);
      if (*p != ':') return NULL;
      p = skip_ws(p + 1);
      double num = 0;
      if (strcmp(key, "area") == 0) {
         p = parse_json_string(p, req->area, sizeof(req->area));
      } else if (strcmp(key, "wireType") == 0) {
         p = parse_json_string(p, req->wire_type, sizeof(req->wire_type));
      } else if (strcmp(key, "index") == 0) {
         p = parse_json_number(p, &num);
         if (p) { req->index = (int)num; req->has_index = true; }
      } else if (strcmp(key, "subindex") == 0) {
         p = parse_json_number(p, &num);
         if (p) { req->subindex = (int)num; req->has_subindex = true; }
      } else if (strcmp(key, "bitOffset") == 0) {
         p = parse_json_number(p, &num);
         if (p) { req->bit_offset = (int)num; req->has_bit_offset = true; }
      } else {
         p = skip_json_value(p);
      }
      if (!p) return NULL;
      p = skip_ws(p);
      if (*p == '}') return p + 1;
      if (*p != ',') return NULL;
      p = skip_ws(p + 1);
   }
   return NULL;
}

static bool parse_request(const char *line, request_t *req) {
   memset(req, 0, sizeof(*req));
   const char *p = skip_ws(line);
   if (*p != '{') return false;
   p = skip_ws(p + 1);
   if (*p == '}') return true;
   while (*p) {
      char key[64];
      p = parse_json_string(p, key, sizeof(key));
      if (!p) return false;
      p = skip_ws(p);
      if (*p != ':') return false;
      p = skip_ws(p + 1);
      double num = 0;
      if (strcmp(key, "id") == 0) {
         p = parse_json_number(p, &num);
         if (p) { req->id = (int64_t)num; req->has_id = true; }
      } else if (strcmp(key, "deadline") == 0) {
         p = parse_json_number(p, &num);
         if (p) { req->deadline = num; req->has_deadline = true; }
      } else if (strcmp(key, "op") == 0) {
         p = parse_json_string(p, req->op, sizeof(req->op));
      } else if (strcmp(key, "interfaceName") == 0) {
         if (strncmp(p, "null", 4) == 0) p += 4;
         else {
            p = parse_json_string(p, req->interface_name, sizeof(req->interface_name));
            if (p) req->has_interface = true;
         }
      } else if (strcmp(key, "position") == 0) {
         if (strncmp(p, "null", 4) == 0) p += 4;
         else {
            p = parse_json_number(p, &num);
            if (p) { req->position = (int)num; req->has_position = true; }
         }
      } else if (strcmp(key, "vendorId") == 0) {
         if (strncmp(p, "null", 4) == 0) p += 4;
         else {
            p = parse_json_number(p, &num);
            if (p) { req->vendor_id = (uint32_t)num; req->has_vendor_id = true; }
         }
      } else if (strcmp(key, "productCode") == 0) {
         if (strncmp(p, "null", 4) == 0) p += 4;
         else {
            p = parse_json_number(p, &num);
            if (p) { req->product_code = (uint32_t)num; req->has_product_code = true; }
         }
      } else if (strcmp(key, "revision") == 0) {
         if (strncmp(p, "null", 4) == 0) p += 4;
         else {
            p = parse_json_number(p, &num);
            if (p) { req->revision = (uint32_t)num; req->has_revision = true; }
         }
      } else if (strcmp(key, "hex") == 0) {
         if (strncmp(p, "null", 4) == 0) p += 4;
         else {
            p = parse_json_string(p, req->hex, sizeof(req->hex));
            if (p) req->has_hex = true;
         }
      } else if (strcmp(key, "fields") == 0) {
         p = parse_fields_object(p, req);
      } else {
         p = skip_json_value(p);
      }
      if (!p) return false;
      p = skip_ws(p);
      if (*p == '}') return true;
      if (*p != ',') return false;
      p = skip_ws(p + 1);
   }
   return false;
}

/* =========================================================================
 * Wire-type helpers & hex conversion
 * ========================================================================= */

static const char *coe_wire_type(uint16_t dt) {
   switch (dt) {
      case 1:
      case 48: return "BOOL";
      case 2:  return "INT8";
      case 3:  return "INT16";
      case 4:  return "INT32";
      case 5:  return "UINT8";
      case 6:  return "UINT16";
      case 7:  return "UINT32";
      case 8:  return "REAL32";
      case 9:  return "STRING";
      default: return NULL;
   }
}

static int scalar_bits(const char *wire) {
   if (strcmp(wire, "BOOL") == 0) return 1;
   if (strcmp(wire, "UINT8") == 0 || strcmp(wire, "INT8") == 0) return 8;
   if (strcmp(wire, "UINT16") == 0 || strcmp(wire, "INT16") == 0) return 16;
   if (strcmp(wire, "UINT32") == 0 || strcmp(wire, "INT32") == 0 || strcmp(wire, "REAL32") == 0) return 32;
   return -1;
}

static int parse_hex_bytes(const char *hex, uint8_t *out, size_t max_bytes) {
   size_t n = strlen(hex);
   if ((n & 1) != 0 || n / 2 > max_bytes) return -1;
   for (size_t i = 0; i < n / 2; i++) {
      char hi = hex[i * 2], lo = hex[i * 2 + 1];
      if (!isxdigit((unsigned char)hi) || !isxdigit((unsigned char)lo)) return -1;
      int hv = isdigit((unsigned char)hi) ? hi - '0' : tolower((unsigned char)hi) - 'a' + 10;
      int lv = isdigit((unsigned char)lo) ? lo - '0' : tolower((unsigned char)lo) - 'a' + 10;
      out[i] = (uint8_t)((hv << 4) | lv);
   }
   return (int)(n / 2);
}

/* Bit-slice read/write on arbitrary byte buffers (little-endian bit numbering) */
static uint64_t read_bits_le(const uint8_t *buf, size_t buf_len, int bit_offset, int bit_count) {
   uint64_t val = 0;
   for (int i = 0; i < bit_count; i++) {
      int bi = (bit_offset + i) / 8;
      int bit = (bit_offset + i) % 8;
      if ((size_t)bi < buf_len && (buf[bi] & (1u << bit))) {
         val |= (1ULL << i);
      }
   }
   return val;
}

static void write_bits_le(uint8_t *buf, size_t buf_len, int bit_offset, int bit_count, uint64_t val) {
   for (int i = 0; i < bit_count; i++) {
      int bi = (bit_offset + i) / 8;
      int bit = (bit_offset + i) % 8;
      if ((size_t)bi < buf_len) {
         if (val & (1ULL << i)) buf[bi] |= (uint8_t)(1u << bit);
         else buf[bi] &= (uint8_t)~(1u << bit);
      }
   }
}

/* =========================================================================
 * Thread-safe command queue (stdin reader thread -> bus main loop)
 * ========================================================================= */

typedef struct {
   char *lines[MAX_QUEUE_LEN];
   int head;
   int tail;
   int count;
   bool eof;
#ifdef _WIN32
   CRITICAL_SECTION mu;
   CONDITION_VARIABLE cv_not_empty;
   CONDITION_VARIABLE cv_not_full;
#else
   pthread_mutex_t mu;
   pthread_cond_t cv_not_empty;
   pthread_cond_t cv_not_full;
#endif
} cmd_queue_t;

static void q_init(cmd_queue_t *q) {
   memset(q, 0, sizeof(*q));
#ifdef _WIN32
   InitializeCriticalSection(&q->mu);
   InitializeConditionVariable(&q->cv_not_empty);
   InitializeConditionVariable(&q->cv_not_full);
#else
   pthread_mutex_init(&q->mu, NULL);
   pthread_cond_init(&q->cv_not_empty, NULL);
   pthread_cond_init(&q->cv_not_full, NULL);
#endif
}

static void q_push(cmd_queue_t *q, char *line) {
#ifdef _WIN32
   EnterCriticalSection(&q->mu);
   while (q->count >= MAX_QUEUE_LEN && !q->eof) {
      SleepConditionVariableCS(&q->cv_not_full, &q->mu, INFINITE);
   }
   if (line) {
      q->lines[q->tail] = line;
      q->tail = (q->tail + 1) % MAX_QUEUE_LEN;
      q->count++;
   } else {
      q->eof = true;
   }
   WakeConditionVariable(&q->cv_not_empty);
   LeaveCriticalSection(&q->mu);
#else
   pthread_mutex_lock(&q->mu);
   while (q->count >= MAX_QUEUE_LEN && !q->eof) {
      pthread_cond_wait(&q->cv_not_full, &q->mu);
   }
   if (line) {
      q->lines[q->tail] = line;
      q->tail = (q->tail + 1) % MAX_QUEUE_LEN;
      q->count++;
   } else {
      q->eof = true;
   }
   pthread_cond_signal(&q->cv_not_empty);
   pthread_mutex_unlock(&q->mu);
#endif
}

/* Returns: 1 if got line, 0 if timed out, -1 if EOF */
static int q_pop(cmd_queue_t *q, char **out_line, int timeout_ms) {
   *out_line = NULL;
#ifdef _WIN32
   EnterCriticalSection(&q->mu);
   while (q->count == 0 && !q->eof) {
      if (timeout_ms == 0) {
         LeaveCriticalSection(&q->mu);
         return 0;
      }
      DWORD wait_ms = (timeout_ms < 0) ? INFINITE : (DWORD)timeout_ms;
      if (!SleepConditionVariableCS(&q->cv_not_empty, &q->mu, wait_ms)) {
         LeaveCriticalSection(&q->mu);
         return 0;
      }
      if (timeout_ms > 0) break;
   }
   if (q->count > 0) {
      *out_line = q->lines[q->head];
      q->head = (q->head + 1) % MAX_QUEUE_LEN;
      q->count--;
      WakeConditionVariable(&q->cv_not_full);
      LeaveCriticalSection(&q->mu);
      return 1;
   }
   bool eof = q->eof;
   LeaveCriticalSection(&q->mu);
   return eof ? -1 : 0;
#else
   pthread_mutex_lock(&q->mu);
   while (q->count == 0 && !q->eof) {
      if (timeout_ms == 0) {
         pthread_mutex_unlock(&q->mu);
         return 0;
      }
      if (timeout_ms < 0) {
         pthread_cond_wait(&q->cv_not_empty, &q->mu);
      } else {
         struct timespec ts;
         clock_gettime(CLOCK_REALTIME, &ts);
         ts.tv_sec += timeout_ms / 1000;
         ts.tv_nsec += (long)(timeout_ms % 1000) * 1000000L;
         if (ts.tv_nsec >= 1000000000L) {
            ts.tv_sec++;
            ts.tv_nsec -= 1000000000L;
         }
         int rc = pthread_cond_timedwait(&q->cv_not_empty, &q->mu, &ts);
         if (rc == ETIMEDOUT) {
            pthread_mutex_unlock(&q->mu);
            return 0;
         }
      }
   }
   if (q->count > 0) {
      *out_line = q->lines[q->head];
      q->head = (q->head + 1) % MAX_QUEUE_LEN;
      q->count--;
      pthread_cond_signal(&q->cv_not_full);
      pthread_mutex_unlock(&q->mu);
      return 1;
   }
   bool eof = q->eof;
   pthread_mutex_unlock(&q->mu);
   return eof ? -1 : 0;
#endif
}

static cmd_queue_t g_queue;

#ifdef _WIN32
static unsigned __stdcall stdin_thread_fn(void *arg) {
#else
static void *stdin_thread_fn(void *arg) {
#endif
   (void)arg;
   static char buf[MAX_LINE_BYTES];
   while (fgets(buf, sizeof(buf), stdin) != NULL) {
      size_t len = strlen(buf);
      char *copy = (char *)malloc(len + 1);
      if (!copy) break;
      memcpy(copy, buf, len + 1);
      q_push(&g_queue, copy);
   }
   q_push(&g_queue, NULL);
#ifdef _WIN32
   return 0;
#else
   return NULL;
#endif
}

/* =========================================================================
 * Bus State (Real SOEM v2.0.1 + Optional Deterministic Fixture Mode)
 * ========================================================================= */

typedef struct {
   int start_bit;
   int total_bits;
   bool valid;
} pdo_layout_t;

typedef struct {
   int pos;
   bool is_output;
   int index;
   int subindex;
   int bit_offset;
   int bits;
} verified_pdo_t;

typedef struct {
   int index;
   int subindex;
   int bit_offset;
   int bits;
   uint64_t seed_val;
   bool has_seed;
} rxpdo_entry_t;

#define MAX_RXPDO_CACHE 64

typedef struct {
   bool fixture_mode;
   bool open;
   bool mapped;
   bool cyclic;
   char ifname[256];
   char fault[256];
   iface_lock_t lock;
   uint64_t last_contact_ms;
   uint64_t next_cycle_ms;
   int expected_wkc;
   int inputs_wkc;
   int bad_wkc;
   bool has_dc;

   /* SOEM context and IOmap (allocated on heap to keep stack small) */
   ecx_contextt *ctx;
   uint8_t iomap[MAX_IOMAP_BYTES];

   /* Per-slave tracking (1-based index up to EC_MAXSLAVE) */
   bool output_owner[EC_MAXSLAVE];
   pdo_layout_t in_layout[EC_MAXSLAVE];
   pdo_layout_t out_layout[EC_MAXSLAVE];
   bool rxpdo_loaded[EC_MAXSLAVE];
   int rxpdo_count[EC_MAXSLAVE];
   rxpdo_entry_t rxpdo_entries[EC_MAXSLAVE][MAX_RXPDO_CACHE];
   verified_pdo_t verified[MAX_VERIFIED_PDOS];
   int verified_count;

   /* Fixture state (used only when --fixture is passed) */
   uint16_t fx_state;
   uint8_t fx_sdo_2000[2];
   uint8_t fx_output[1];
   uint8_t fx_input[1];
} bus_t;

static void bus_init(bus_t *b, bool fixture_mode) {
   memset(b, 0, sizeof(*b));
   b->fixture_mode = fixture_mode;
   b->lock = IFACE_LOCK_INVALID;
   b->last_contact_ms = now_mono_ms();
   b->fx_state = EC_STATE_PRE_OP;
   b->fx_sdo_2000[0] = 0x14;
   b->fx_sdo_2000[1] = 0x00;
   b->fx_output[0] = 0x80;
   b->fx_input[0] = 0x08;
}

static void bus_close(bus_t *b) {
   if (b->open) {
      if (!b->fixture_mode && b->ctx) {
         if (b->mapped) {
            /* Zero outputs and step cleanly OP -> SAFE-OP -> PRE-OP -> INIT so drives don't latch bus-loss faults */
            if (b->cyclic) {
               for (int i = 1; i <= b->ctx->slavecount; i++) {
                  ec_slavet *sl = &b->ctx->slavelist[i];
                  size_t olen = sl->Obytes ? sl->Obytes : (sl->Obits + 7U) / 8U;
                  if (b->out_layout[i].valid && sl->outputs && olen > 0) {
                     write_bits_le(sl->outputs, olen, b->out_layout[i].start_bit, b->out_layout[i].total_bits, 0);
                  }
               }
               ecx_send_processdata(b->ctx);
               ecx_receive_processdata(b->ctx, EC_TIMEOUTRET);
               b->ctx->slavelist[0].state = EC_STATE_SAFE_OP;
               ecx_writestate(b->ctx, 0);
               ecx_statecheck(b->ctx, 0, EC_STATE_SAFE_OP, 100000);
               b->ctx->slavelist[0].state = EC_STATE_PRE_OP;
               ecx_writestate(b->ctx, 0);
               ecx_statecheck(b->ctx, 0, EC_STATE_PRE_OP, 100000);
            }
            b->ctx->slavelist[0].state = EC_STATE_INIT;
            ecx_writestate(b->ctx, 0);
            ecx_statecheck(b->ctx, 0, EC_STATE_INIT, 100000);
            if (b->has_dc) {
               for (int i = 1; i <= b->ctx->slavecount; i++) {
                  if (b->ctx->slavelist[i].hasdc) {
                     ecx_dcsync0(b->ctx, (uint16_t)i, FALSE, 0, 0);
                  }
               }
            }
         }
         ecx_close(b->ctx);
      }
      b->open = false;
      b->mapped = false;
      b->cyclic = false;
      b->has_dc = false;
      memset(b->output_owner, 0, sizeof(b->output_owner));
      memset(b->in_layout, 0, sizeof(b->in_layout));
      memset(b->out_layout, 0, sizeof(b->out_layout));
      memset(b->rxpdo_loaded, 0, sizeof(b->rxpdo_loaded));
      memset(b->rxpdo_count, 0, sizeof(b->rxpdo_count));
      b->verified_count = 0;
   }
   if (b->ctx) {
      free(b->ctx);
      b->ctx = NULL;
   }
   release_interface_lock(&b->lock);
}

#ifndef EC_DEFAULTMBXSM0
#define EC_DEFAULTMBXSM0 0x00010026U
#endif
#ifndef EC_DEFAULTMBXSM1
#define EC_DEFAULTMBXSM1 0x00010022U
#endif

/* Standard ETG.1000 SII word read with settle wait for PDI-emulated EEPROMs */
static bool read_eeprom_slow(ecx_contextt *ctx, uint16_t cfg, uint16_t word_addr, uint32_t *out) {
   for (int attempt = 0; attempt < 3; attempt++) {
      uint8_t cmd[6];
      cmd[0] = 0x00;
      cmd[1] = 0x01; /* EC_ECMD_READ (0x0100 LE) */
      cmd[2] = (uint8_t)(word_addr & 0xFF);
      cmd[3] = (uint8_t)(word_addr >> 8);
      cmd[4] = 0;
      cmd[5] = 0;
      if (ecx_FPWR(&ctx->port, cfg, ECT_REG_EEPCTL, sizeof(cmd), cmd, EC_TIMEOUTRET3) <= 0) continue;
      sleep_ms(2);
      uint16_t st = 0;
      for (int wait = 0; wait < 15; wait++) {
         if (ecx_FPRD(&ctx->port, cfg, ECT_REG_EEPSTAT, sizeof(st), &st, EC_TIMEOUTRET3) > 0) {
            st = etohs(st);
            if (!(st & EC_ESTAT_BUSY)) break;
         }
         sleep_ms(1);
      }
      if (st & (EC_ESTAT_BUSY | EC_ESTAT_NACK)) {
         uint16_t nop = htoes(EC_ECMD_NOP);
         ecx_FPWR(&ctx->port, cfg, ECT_REG_EEPCTL, sizeof(nop), &nop, EC_TIMEOUTRET3);
         sleep_ms(3);
         continue;
      }
      uint32_t dat = 0;
      if (ecx_FPRD(&ctx->port, cfg, ECT_REG_EEPDAT, sizeof(dat), &dat, EC_TIMEOUTRET3) > 0) {
         *out = etohl(dat);
         return true;
      }
   }
   return false;
}

/* Repair slaves whose PDI-emulated EEPROM raced with SOEM's fast ecx_readeeprom1/2 */
static void repair_slow_eeprom_slaves(ecx_contextt *ctx) {
   for (int pos = 1; pos <= ctx->slavecount; pos++) {
      ec_slavet *sl = &ctx->slavelist[pos];
      if (sl->eep_man != 0 && sl->eep_id != 0 && (sl->state & 0x0F) == EC_STATE_PRE_OP && !(sl->state & EC_STATE_ERROR)) {
         continue;
      }
      uint16_t cfg = sl->configadr;
      if (!cfg) continue;

      /* Return slave to INIT and claim EEPROM to master */
      uint16_t init_req = htoes(EC_STATE_INIT | EC_STATE_ACK);
      ecx_FPWRw(&ctx->port, cfg, ECT_REG_ALCTL, init_req, EC_TIMEOUTRET3);
      sleep_ms(5);
      uint8_t b = 2;
      ecx_FPWR(&ctx->port, cfg, ECT_REG_EEPCFG, 1, &b, EC_TIMEOUTRET3);
      b = 0;
      ecx_FPWR(&ctx->port, cfg, ECT_REG_EEPCFG, 1, &b, EC_TIMEOUTRET3);
      sl->eep_pdi = 0;

      uint32_t v = 0;
      if (read_eeprom_slow(ctx, cfg, ECT_SII_MANUF, &v)) sl->eep_man = v;
      if (read_eeprom_slow(ctx, cfg, ECT_SII_ID, &v)) sl->eep_id = v;
      if (read_eeprom_slow(ctx, cfg, ECT_SII_REV, &v)) sl->eep_rev = v;
      if (read_eeprom_slow(ctx, cfg, ECT_SII_SER, &v)) sl->eep_ser = v;
      if (read_eeprom_slow(ctx, cfg, ECT_SII_RXMBXADR, &v)) {
         sl->mbx_wo = (uint16_t)(v & 0xFFFF);
         sl->mbx_l = (uint16_t)(v >> 16);
      }
      if (sl->mbx_l > 0 && read_eeprom_slow(ctx, cfg, ECT_SII_TXMBXADR, &v)) {
         sl->mbx_ro = (uint16_t)(v & 0xFFFF);
         sl->mbx_rl = (uint16_t)(v >> 16);
         if (sl->mbx_rl == 0) sl->mbx_rl = sl->mbx_l;
      }
      if (sl->mbx_l > 0 && read_eeprom_slow(ctx, cfg, ECT_SII_MBXPROTO, &v)) {
         sl->mbx_proto = (uint16_t)(v & 0xFFFF);
      }

      /* Walk standard SII categories from word 0x0040 to recover SM, FMMU and STRINGS */
      uint16_t wptr = 0x0040;
      bool got_str = (sl->name[0] != '?'), got_sm = false, got_fmmu = false;
      for (int cat_iter = 0; cat_iter < 32 && !(got_str && got_sm && got_fmmu); cat_iter++) {
         uint32_t hdr = 0;
         if (!read_eeprom_slow(ctx, cfg, wptr, &hdr)) break;
         uint16_t ctype = (uint16_t)(hdr & 0x7FFF);
         uint16_t clen = (uint16_t)(hdr >> 16); /* length in 16-bit words */
         if (ctype == 0x7FFF || ctype == 0 || clen == 0 || clen > 4096) break;
         uint16_t body = (uint16_t)(wptr + 2);

         if (ctype == ECT_SII_STRING && sl->name[0] == '?') {
            uint8_t sbuf[64] = {0};
            uint32_t first_w = 0;
            if (read_eeprom_slow(ctx, cfg, body, &first_w)) {
               memcpy(sbuf, &first_w, 4);
               if (sbuf[0] >= 1 && sbuf[1] > 0 && sbuf[1] < sizeof(sl->name)) {
                  size_t need = (size_t)sbuf[1] + 2;
                  if (need > sizeof(sbuf)) need = sizeof(sbuf);
                  for (size_t off = 4; off < need; off += 4) {
                     uint32_t w = 0;
                     if (!read_eeprom_slow(ctx, cfg, (uint16_t)(body + (uint16_t)(off / 2)), &w)) break;
                     memcpy(sbuf + off, &w, 4);
                  }
                  memcpy(sl->name, sbuf + 2, sbuf[1]);
                  sl->name[sbuf[1]] = '\0';
                  got_str = true;
               }
            }
         } else if (ctype == ECT_SII_SM) {
            got_sm = true;
            int nsm = clen / 4;
            if (nsm > EC_MAXSM) nsm = EC_MAXSM;
            for (int sm = 0; sm < nsm; sm++) {
               uint32_t w0 = 0, w1 = 0;
               if (!read_eeprom_slow(ctx, cfg, (uint16_t)(body + sm * 4), &w0)) break;
               if (!read_eeprom_slow(ctx, cfg, (uint16_t)(body + sm * 4 + 2), &w1)) break;
               uint16_t ph_start = (uint16_t)(w0 & 0xFFFF);
               uint16_t ph_len = (uint16_t)(w0 >> 16);
               uint8_t creg = (uint8_t)(w1 & 0xFF);
               uint8_t act = (uint8_t)((w1 >> 16) & 0xFF);
               sl->SM[sm].StartAddr = htoes(ph_start);
               sl->SM[sm].SMlength = htoes(ph_len);
               sl->SM[sm].SMflags = htoel((uint32_t)creg | ((uint32_t)act << 16));
               if (sm < 4) sl->SMtype[sm] = (uint8_t)(sm + 1);
            }
         } else if (ctype == ECT_SII_FMMU) {
            got_fmmu = true;
            uint32_t w0 = 0;
            if (read_eeprom_slow(ctx, cfg, body, &w0)) {
               uint8_t f0 = (uint8_t)(w0 & 0xFF), f1 = (uint8_t)((w0 >> 8) & 0xFF);
               uint8_t f2 = (uint8_t)((w0 >> 16) & 0xFF), f3 = (uint8_t)((w0 >> 24) & 0xFF);
               if (f0 != 0xFF) sl->FMMU0func = f0;
               if (f1 != 0xFF) sl->FMMU1func = f1;
               if (f2 != 0xFF) sl->FMMU2func = f2;
               if (f3 != 0xFF) sl->FMMU3func = f3;
            }
         }
         wptr = (uint16_t)(body + clen);
      }

      if (sl->mbx_l > 0) {
         if (sl->SM[0].StartAddr == 0) {
            sl->SM[0].StartAddr = htoes(sl->mbx_wo ? sl->mbx_wo : 0x1000);
            sl->SM[0].SMlength = htoes(sl->mbx_l);
            sl->SM[0].SMflags = htoel(EC_DEFAULTMBXSM0);
            sl->SMtype[0] = 1;
         }
         if (sl->SM[1].StartAddr == 0) {
            sl->SM[1].StartAddr = htoes(sl->mbx_ro ? sl->mbx_ro : 0x1080);
            sl->SM[1].SMlength = htoes(sl->mbx_rl ? sl->mbx_rl : sl->mbx_l);
            sl->SM[1].SMflags = htoel(EC_DEFAULTMBXSM1);
            sl->SMtype[1] = 2;
         }
         ecx_FPWR(&ctx->port, cfg, ECT_REG_SM0, sizeof(ec_smt) * 2, &sl->SM[0], EC_TIMEOUTRET3);
      }

      /* Hand EEPROM back to PDI and request PRE-OP */
      b = 1;
      ecx_FPWR(&ctx->port, cfg, ECT_REG_EEPCFG, 1, &b, EC_TIMEOUTRET3);
      sl->eep_pdi = 1;
      uint16_t preop_req = htoes(EC_STATE_PRE_OP | EC_STATE_ACK);
      ecx_FPWRw(&ctx->port, cfg, ECT_REG_ALCTL, preop_req, EC_TIMEOUTRET3);
      ecx_statecheck(ctx, (uint16_t)pos, EC_STATE_PRE_OP, EC_TIMEOUTSTATE);
      ecx_readstate(ctx);

      /* Fallback to CoE 0x1008 device name if SII string was absent */
      if ((sl->name[0] == '?' || !sl->name[0]) && (sl->mbx_proto & ECT_MBXPROT_COE) && (sl->state & 0x0F) == EC_STATE_PRE_OP) {
         char dname[EC_MAXNAME + 1] = {0};
         int dsz = EC_MAXNAME;
         if (ecx_SDOread(ctx, (uint16_t)pos, 0x1008, 0, FALSE, &dsz, dname, SDO_TIMEOUT_US) > 0 && dsz > 0) {
            dname[dsz < EC_MAXNAME ? dsz : EC_MAXNAME] = '\0';
            snprintf(sl->name, sizeof(sl->name), "%s", dname);
         }
      }
      if (sl->name[0] == '?' && (sl->eep_man || sl->eep_id)) {
         snprintf(sl->name, EC_MAXNAME, "? M:%08x I:%08x", (unsigned)sl->eep_man, (unsigned)sl->eep_id);
      }
   }
}

static bool bus_open(bus_t *b, const char *ifname, char *err, size_t err_len) {
   if (b->fault[0]) {
      snprintf(err, err_len, "%s", b->fault);
      return false;
   }
   if (b->open) {
      if (strcmp(ifname, b->ifname) != 0) {
         snprintf(err, err_len, "Network interface changed");
         return false;
      }
      return true;
   }

   if (b->fixture_mode) {
      if (strcmp(ifname, "fixture0") != 0) {
         snprintf(err, err_len, "Select a network interface on this Builder host");
         return false;
      }
      b->lock = claim_interface_lock(ifname, err, err_len);
      if (b->lock == IFACE_LOCK_INVALID) return false;
      snprintf(b->ifname, sizeof(b->ifname), "%s", ifname);
      b->open = true;
      b->fx_state = EC_STATE_PRE_OP;
      return true;
   }

   if (!ensure_npcap_loaded(err, err_len)) return false;

   /* Verify interface is a real adapter on this host */
   bool found = false;
   ec_adaptert *adapters = ec_find_adapters();
   for (ec_adaptert *a = adapters; a != NULL; a = a->next) {
      if (strcmp(a->name, ifname) == 0) {
         found = true;
         break;
      }
   }
   ec_free_adapters(adapters);
   if (!found) {
      snprintf(err, err_len, "Select a network interface on this Builder host");
      return false;
   }

   b->lock = claim_interface_lock(ifname, err, err_len);
   if (b->lock == IFACE_LOCK_INVALID) return false;

   b->ctx = (ecx_contextt *)calloc(1, sizeof(ecx_contextt));
   if (!b->ctx) {
      release_interface_lock(&b->lock);
      snprintf(err, err_len, "Out of memory allocating SOEM context");
      return false;
   }

   if (ecx_init(b->ctx, ifname) <= 0) {
      free(b->ctx);
      b->ctx = NULL;
      release_interface_lock(&b->lock);
      snprintf(err, err_len, "Cannot open Ethernet interface %s (check permissions / Npcap)", ifname);
      return false;
   }

   /* Safety check: broadcast-read AL status before touching the bus */
   uint16_t active = 0;
   if (ecx_BRD(&b->ctx->port, 0x0000, ECT_REG_ALSTAT, sizeof(active), &active, EC_TIMEOUTRET3) > 0) {
      active = etohs(active);
      if ((active & (EC_STATE_SAFE_OP | EC_STATE_OPERATIONAL)) && !(active & EC_STATE_ERROR)) {
         ecx_close(b->ctx);
         free(b->ctx);
         b->ctx = NULL;
         release_interface_lock(&b->lock);
         snprintf(err, err_len, "Another master may own this bus (SAFE-OP/OP). Stop it before scanning.");
         return false;
      }
   }

   int slaves = 0;
   for (int attempt = 0; attempt < 5; attempt++) {
      slaves = ecx_config_init(b->ctx);
      if (slaves > 0) break;
      sleep_ms(120);
   }
   if (slaves <= 0) {
      ecx_close(b->ctx);
      free(b->ctx);
      b->ctx = NULL;
      release_interface_lock(&b->lock);
      snprintf(err, err_len, "No EtherCAT slaves replied on %s", ifname);
      return false;
   }

   /* Fast check for PRE-OP, repair any slow PDI-emulated EEPROM slaves, then refresh states. */
   ecx_statecheck(b->ctx, 0, EC_STATE_PRE_OP, 100000);
   ecx_readstate(b->ctx);
   repair_slow_eeprom_slaves(b->ctx);
   for (int i = 1; i <= b->ctx->slavecount; i++) {
      ec_slavet *sl = &b->ctx->slavelist[i];
      fprintf(stderr, "ecat-worker: slave %d '%s' man=0x%08X id=0x%08X rev=0x%08X cfg=0x%04X state=0x%02X al=0x%04X mbx=0x%04X wo=0x%04X(%u) ro=0x%04X(%u) SM0=(0x%04X,%u,0x%08X) SM1=(0x%04X,%u,0x%08X)\n",
              i, sl->name, (unsigned)sl->eep_man, (unsigned)sl->eep_id, (unsigned)sl->eep_rev,
              (unsigned)sl->configadr, (unsigned)sl->state, (unsigned)sl->ALstatuscode, (unsigned)sl->mbx_proto,
              (unsigned)sl->mbx_wo, (unsigned)sl->mbx_l, (unsigned)sl->mbx_ro, (unsigned)sl->mbx_rl,
              (unsigned)etohs(sl->SM[0].StartAddr), (unsigned)etohs(sl->SM[0].SMlength), (unsigned)etohl(sl->SM[0].SMflags),
              (unsigned)etohs(sl->SM[1].StartAddr), (unsigned)etohs(sl->SM[1].SMlength), (unsigned)etohl(sl->SM[1].SMflags));
   }

   snprintf(b->ifname, sizeof(b->ifname), "%s", ifname);
   b->open = true;
   return true;
}

/* Helper to read an unsigned little-endian integer via SDO */
static bool sdo_read_uint(ecx_contextt *ctx, uint16_t pos, uint16_t idx, uint8_t sub, uint32_t *out) {
   uint8_t buf[8] = {0};
   int sz = sizeof(buf);
   if (ecx_SDOread(ctx, pos, idx, sub, FALSE, &sz, buf, SDO_TIMEOUT_US) <= 0 || sz <= 0) return false;
   uint32_t v = 0;
   for (int i = 0; i < sz && i < 4; i++) v |= ((uint32_t)buf[i] << (8 * i));
   *out = v;
   return true;
}

static bool bus_exchange(bus_t *b, char *err, size_t err_len) {
   if (b->fixture_mode) {
      /* Plant reflects output bit 0 to input bit 0 and preserves input bit 3 */
      b->fx_input[0] = (uint8_t)(0x08 | (b->fx_output[0] & 0x01));
      b->next_cycle_ms = now_mono_ms() + CYCLIC_PERIOD_MS;
      return true;
   }
   int min_wkc = b->inputs_wkc;
   for (int p = 1; p <= b->ctx->slavecount; p++) {
      if (b->output_owner[p] && (b->ctx->slavelist[p].Obytes > 0 || b->ctx->slavelist[p].Obits > 0)) {
         min_wkc += 2;
      }
   }
   if (min_wkc > b->expected_wkc) min_wkc = b->expected_wkc;
   if (ecx_send_processdata(b->ctx) <= 0) {
      b->bad_wkc++;
      if (b->bad_wkc >= BAD_WKC_LIMIT) {
         snprintf(err, err_len, "EtherCAT process image was not transmitted");
         return false;
      }
      b->next_cycle_ms = now_mono_ms() + CYCLIC_PERIOD_MS;
      return true;
   }
   int wkc = ecx_receive_processdata(b->ctx, EC_TIMEOUTRET);
   if (wkc < min_wkc) {
      b->bad_wkc++;
      if (b->bad_wkc >= BAD_WKC_LIMIT) {
         snprintf(err, err_len, "EtherCAT working counter %d, expected >= %d", wkc, min_wkc);
         return false;
      }
   } else {
      b->bad_wkc = 0;
   }
   b->next_cycle_ms = now_mono_ms() + CYCLIC_PERIOD_MS;
   return true;
}

static bool bus_start_pdo(bus_t *b, char *err, size_t err_len) {
   if (b->cyclic) return true;
   b->mapped = true;

   if (b->fixture_mode) {
      b->fx_state = EC_STATE_SAFE_OP;
      b->in_layout[1] = (pdo_layout_t){0, 8, true};
      b->out_layout[1] = (pdo_layout_t){0, 8, true};
      b->expected_wkc = 3;
      b->inputs_wkc = 1;
      b->cyclic = true;
      return bus_exchange(b, err, err_len);
   }

   /* Prefer SM-Synchron (SM2=1, SM3=0x0022 SM2-sync or 1) or Free-Run (0) when supported by slave
    * (0x1C32:04 / 0x1C33:04) so cyclic OP works reliably on both PCIe NICs and USB Ethernet adapters
    * without DC PLL faults. Fall back to DC SYNC0 only for DC-only slaves. */
   bool needs_dc[EC_MAXSLAVE] = {false};
   bool any_dc = false;
   uint32_t dc_cycle_ns[EC_MAXSLAVE] = {0};
   for (int pos = 1; pos <= b->ctx->slavecount; pos++) {
      ec_slavet *sl = &b->ctx->slavelist[pos];
      if (sl->mbx_proto & ECT_MBXPROT_COE) {
         uint32_t sup2 = 0, sup3 = 0;
         bool has_sup2 = sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C32, 4, &sup2);
         bool has_sup3 = sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C33, 4, &sup3);
         if (has_sup2) {
            bool configured_non_dc = false;
            if (sup2 & 0x02U) {
               /* ETG.1000: SM2 = 1 (SM-Synchron), SM3 = 0x0022 (34 = Synchron with SM2 event) or 1 */
               uint16_t sm2_sync = htoes(1);
               uint16_t sm3_sm2sync = htoes(0x0022);
               uint16_t sm3_sync = htoes(1);
               ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C32, 1, FALSE, sizeof(sm2_sync), &sm2_sync, SDO_TIMEOUT_US);
               if (ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C33, 1, FALSE, sizeof(sm3_sm2sync), &sm3_sm2sync, SDO_TIMEOUT_US) <= 0) {
                  ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C33, 1, FALSE, sizeof(sm3_sync), &sm3_sync, SDO_TIMEOUT_US);
               }
               if (sl->hasdc) ecx_dcsync0(b->ctx, (uint16_t)pos, FALSE, 0, 0);
               uint32_t cur2 = 0, cur3 = 0;
               bool ok2 = !sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C32, 1, &cur2) || cur2 != 2U;
               bool ok3 = !has_sup3 || !sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C33, 1, &cur3) || cur3 != 2U;
               configured_non_dc = (ok2 && ok3);
            }
            if (!configured_non_dc && (sup2 & 0x01U)) {
               uint16_t free_run = htoes(0);
               ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C32, 1, FALSE, sizeof(free_run), &free_run, SDO_TIMEOUT_US);
               ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C33, 1, FALSE, sizeof(free_run), &free_run, SDO_TIMEOUT_US);
               if (sl->hasdc) ecx_dcsync0(b->ctx, (uint16_t)pos, FALSE, 0, 0);
               uint32_t cur2 = 0, cur3 = 0;
               bool ok2 = !sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C32, 1, &cur2) || cur2 != 2U;
               bool ok3 = !has_sup3 || !sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C33, 1, &cur3) || cur3 != 2U;
               configured_non_dc = (ok2 && ok3);
            }
            if (!configured_non_dc && (sup2 & 0x04U) && sl->hasdc) {
               uint16_t dc_mode = htoes(2);
               uint32_t min_cyc = 0;
               uint32_t cyc = 4000000U; /* 4 ms standard CiA 402 DC cycle */
               if (sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C32, 5, &min_cyc) && min_cyc > cyc && min_cyc <= 20000000U) {
                  cyc = min_cyc;
               }
               uint32_t cyc_le = htoel(cyc);
               ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C32, 1, FALSE, sizeof(dc_mode), &dc_mode, SDO_TIMEOUT_US);
               ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C33, 1, FALSE, sizeof(dc_mode), &dc_mode, SDO_TIMEOUT_US);
               ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C32, 2, FALSE, sizeof(cyc_le), &cyc_le, SDO_TIMEOUT_US);
               ecx_SDOwrite(b->ctx, (uint16_t)pos, 0x1C33, 2, FALSE, sizeof(cyc_le), &cyc_le, SDO_TIMEOUT_US);
               needs_dc[pos] = true;
               dc_cycle_ns[pos] = cyc;
               any_dc = true;
            }
         }
      }
   }

   /* Set standard ETG.1000 ESC Process Data Watchdog (0x0400=2498 -> 100us tick, 0x0420=20000 -> 2000ms)
    * so non-RT OS scheduling / SDO polling on USB-Ethernet does not starve SM watchdog while still
    * safely tripping on cable unplug or master loss. */
   for (int pos = 1; pos <= b->ctx->slavecount; pos++) {
      uint16_t cfg = b->ctx->slavelist[pos].configadr;
      uint16_t wd_div = htoes(2498);
      uint16_t wd_sm = htoes(20000);
      ecx_FPWR(&b->ctx->port, cfg, 0x0400, sizeof(wd_div), &wd_div, EC_TIMEOUTRET3);
      ecx_FPWR(&b->ctx->port, cfg, 0x0420, sizeof(wd_sm), &wd_sm, EC_TIMEOUTRET3);
   }

   memset(b->iomap, 0, sizeof(b->iomap));
   int size = ecx_config_map_group(b->ctx, b->iomap, 0);
   if (size <= 0 || size > MAX_IOMAP_BYTES) {
      snprintf(err, err_len, "Process image exceeds 4096-byte map or is empty (%d bytes)", size);
      return false;
   }

   if (any_dc && ecx_configdc(b->ctx)) {
      b->has_dc = true;
      for (int pos = 1; pos <= b->ctx->slavecount; pos++) {
         if (needs_dc[pos] && b->ctx->slavelist[pos].hasdc) {
            uint32_t cyc = dc_cycle_ns[pos] ? dc_cycle_ns[pos] : (CYCLIC_PERIOD_MS * 1000000U);
            ecx_dcsync0(b->ctx, (uint16_t)pos, TRUE, cyc, (int32_t)(cyc / 2U));
         }
      }
   }

   if (ecx_statecheck(b->ctx, 0, EC_STATE_SAFE_OP, 500000) != EC_STATE_SAFE_OP) {
      ecx_readstate(b->ctx);
      for (int pos = 1; pos <= b->ctx->slavecount; pos++) {
         ec_slavet *sl = &b->ctx->slavelist[pos];
         if (sl->state != EC_STATE_SAFE_OP) {
            fprintf(stderr, "ecat-worker: slave %d failed SAFE-OP state=0x%02X al=0x%04X (%s)\n",
                    pos, sl->state, sl->ALstatuscode, ec_ALstatuscode2string(sl->ALstatuscode));
         }
      }
      snprintf(err, err_len, "PDO map did not reach SAFE-OP");
      return false;
   }

   b->inputs_wkc = b->ctx->grouplist[0].inputsWKC;
   b->expected_wkc = (b->ctx->grouplist[0].outputsWKC * 2) + b->ctx->grouplist[0].inputsWKC;

   /* Discover exact FMMU bit layouts for every slave (works for bit-packed I/O and drives) */
   for (int pos = 1; pos <= b->ctx->slavecount; pos++) {
      ec_slavet *sl = &b->ctx->slavelist[pos];
      uint8_t fmmu_count = 0;
      if (ecx_FPRD(&b->ctx->port, sl->configadr, 0x0004, 1, &fmmu_count, EC_TIMEOUTRET) <= 0) {
         fmmu_count = 0;
      }
      if (fmmu_count > 16) fmmu_count = 16;

      typedef struct { int start; int end; } span_t;
      span_t in_spans[16], out_spans[16];
      int n_in = 0, n_out = 0;

      for (uint8_t slot = 0; slot < fmmu_count; slot++) {
         uint8_t fmmu[16];
         if (ecx_FPRD(&b->ctx->port, sl->configadr, (uint16_t)(0x0600 + slot * 16), 16, fmmu, EC_TIMEOUTRET) <= 0) {
            continue;
         }
         if (!fmmu[12]) continue; /* FMMU inactive */
         uint32_t log_start = (uint32_t)fmmu[0] | ((uint32_t)fmmu[1] << 8) | ((uint32_t)fmmu[2] << 16) | ((uint32_t)fmmu[3] << 24);
         uint16_t log_len = (uint16_t)fmmu[4] | ((uint16_t)fmmu[5] << 8);
         int start = (int)(log_start * 8U + fmmu[6]);
         int bits = (int)(log_len * 8U) - (int)fmmu[6] - (7 - (int)fmmu[7]);
         if (bits <= 0) continue;
         if ((fmmu[11] & 1) && n_in < 16) in_spans[n_in++] = (span_t){start, start + bits};
         if ((fmmu[11] & 2) && n_out < 16) out_spans[n_out++] = (span_t){start, start + bits};
      }

      /* Sort spans and verify contiguous ranges */
      for (int dir = 0; dir < 2; dir++) {
         span_t *sp = (dir == 0) ? in_spans : out_spans;
         int cnt = (dir == 0) ? n_in : n_out;
         for (int i = 0; i < cnt; i++) {
            for (int j = i + 1; j < cnt; j++) {
               if (sp[j].start < sp[i].start) {
                  span_t tmp = sp[i]; sp[i] = sp[j]; sp[j] = tmp;
               }
            }
         }
         bool ok = (cnt > 0);
         for (int i = 0; i + 1 < cnt; i++) {
            if (sp[i].end != sp[i + 1].start) ok = false;
         }
         if (ok) {
            pdo_layout_t lay = { sp[0].start % 8, sp[cnt - 1].end - sp[0].start, true };
            if (dir == 0) b->in_layout[pos] = lay;
            else b->out_layout[pos] = lay;
         } else {
            /* Fallback to SOEM computed byte/bit sizes if FMMU read was unavailable */
            int fallback_bits = (dir == 0) ? (int)(sl->Ibits ? sl->Ibits : sl->Ibytes * 8)
                                           : (int)(sl->Obits ? sl->Obits : sl->Obytes * 8);
            int fallback_start = (dir == 0) ? (int)sl->Istartbit : (int)sl->Ostartbit;
            if (fallback_bits > 0) {
               pdo_layout_t lay = { fallback_start, fallback_bits, true };
               if (dir == 0) b->in_layout[pos] = lay;
               else b->out_layout[pos] = lay;
            }
         }
      }
   }

   b->cyclic = true;
   return bus_exchange(b, err, err_len);
}

static bool check_pdo_address(bus_t *b, int pos, const request_t *req, int bits, char *err, size_t err_len) {
   if (b->fixture_mode) return true;
   uint16_t assignment = (strcmp(req->area, "input") == 0) ? 0x1C13 : 0x1C12;
   uint32_t n_slots = 0;
   if (!sdo_read_uint(b->ctx, (uint16_t)pos, assignment, 0, &n_slots)) {
      snprintf(err, err_len, "The active PDO assignment could not be read from 0x%04X.", assignment);
      return false;
   }
   int offset = 0;
   for (uint32_t slot = 1; slot <= n_slots && slot <= 64; slot++) {
      uint32_t pdo_idx = 0;
      if (!sdo_read_uint(b->ctx, (uint16_t)pos, assignment, (uint8_t)slot, &pdo_idx)) break;
      uint32_t n_entries = 0;
      if (!sdo_read_uint(b->ctx, (uint16_t)pos, (uint16_t)pdo_idx, 0, &n_entries)) continue;
      for (uint32_t sub = 1; sub <= n_entries && sub <= 255; sub++) {
         uint32_t entry = 0;
         if (!sdo_read_uint(b->ctx, (uint16_t)pos, (uint16_t)pdo_idx, (uint8_t)sub, &entry)) continue;
         int e_idx = (int)(entry >> 16);
         int e_sub = (int)((entry >> 8) & 0xFF);
         int e_bits = (int)(entry & 0xFF);
         if (offset == req->bit_offset && e_idx == req->index && e_sub == req->subindex && e_bits == bits) {
            return true;
         }
         offset += e_bits;
      }
   }
   snprintf(err, err_len, "The active PDO assignment differs from this saved mapping. Scan the model again.");
   return false;
}

static bool is_pdo_verified(const bus_t *b, int pos, bool is_out, int idx, int sub, int bit_off, int bits) {
   for (int i = 0; i < b->verified_count; i++) {
      const verified_pdo_t *v = &b->verified[i];
      if (v->pos == pos && v->is_output == is_out && v->index == idx &&
          v->subindex == sub && v->bit_offset == bit_off && v->bits == bits) {
         return true;
      }
   }
   return false;
}

static void mark_pdo_verified(bus_t *b, int pos, bool is_out, int idx, int sub, int bit_off, int bits) {
   if (b->verified_count < MAX_VERIFIED_PDOS) {
      b->verified[b->verified_count++] = (verified_pdo_t){pos, is_out, idx, sub, bit_off, bits};
   }
}

/* Load & cache active RxPDO (0x1C12) entries + safe initial seed values while in PRE-OP (0 SDO calls in OP). */
static void load_rxpdo_cache(bus_t *b, int pos) {
   if (b->fixture_mode || !b->ctx || pos < 1 || pos > b->ctx->slavecount) return;
   if (b->rxpdo_loaded[pos]) return;
   b->rxpdo_loaded[pos] = true;
   b->rxpdo_count[pos] = 0;

   uint32_t n_slots = 0;
   if (!sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C12, 0, &n_slots)) return;
   int offset = 0;
   for (uint32_t slot = 1; slot <= n_slots && slot <= 64; slot++) {
      uint32_t pdo_idx = 0;
      if (!sdo_read_uint(b->ctx, (uint16_t)pos, 0x1C12, (uint8_t)slot, &pdo_idx)) break;
      uint32_t n_entries = 0;
      if (!sdo_read_uint(b->ctx, (uint16_t)pos, (uint16_t)pdo_idx, 0, &n_entries)) continue;
      for (uint32_t s = 1; s <= n_entries && s <= 255; s++) {
         uint32_t entry = 0;
         if (!sdo_read_uint(b->ctx, (uint16_t)pos, (uint16_t)pdo_idx, (uint8_t)s, &entry)) continue;
         int e_idx = (int)(entry >> 16);
         int e_sub = (int)((entry >> 8) & 0xFF);
         int e_bits = (int)(entry & 0xFF);
         if (e_bits > 0 && e_bits <= 64 && b->rxpdo_count[pos] < MAX_RXPDO_CACHE) {
            rxpdo_entry_t item = { e_idx, e_sub, offset, e_bits, 0, false };
            uint16_t src_idx = 0;
            uint8_t src_sub = (uint8_t)e_sub;
            if (e_idx == 0x607A && e_sub == 0) {
               src_idx = 0x6064; /* Target Position <- Position Actual Value */
            } else if ((e_idx == 0x6060 || e_idx == 0x60FF || e_idx == 0x607F || e_idx == 0x60E0 || e_idx == 0x60E1) && e_sub == 0) {
               src_idx = (uint16_t)e_idx;
            }
            if (src_idx != 0) {
               uint8_t buf[8] = {0};
               int sz = (e_bits + 7) / 8;
               if (sz > 0 && sz <= 8 &&
                   ecx_SDOread(b->ctx, (uint16_t)pos, src_idx, src_sub, FALSE, &sz, buf, SDO_TIMEOUT_US) > 0) {
                  uint64_t val = 0;
                  for (int k = 0; k < sz && k < 8; k++) val |= ((uint64_t)buf[k] << (8 * k));
                  item.seed_val = val;
                  item.has_seed = true;
               }
            }
            b->rxpdo_entries[pos][b->rxpdo_count[pos]++] = item;
         }
         offset += e_bits;
      }
   }
}

/* Generic ETG.1000 active RxPDO lookup (cached in-memory so OP cyclic loop never stalls on SDOs). */
static bool find_rxpdo_entry(bus_t *b, int pos, int idx, int sub, int *out_bit_off, int *out_bits) {
   if (b->fixture_mode || !b->ctx || pos < 1 || pos > b->ctx->slavecount) return false;
   if (!b->rxpdo_loaded[pos]) load_rxpdo_cache(b, pos);
   for (int i = 0; i < b->rxpdo_count[pos]; i++) {
      const rxpdo_entry_t *e = &b->rxpdo_entries[pos][i];
      if (e->index == idx && e->subindex == sub) {
         if (out_bit_off) *out_bit_off = e->bit_offset;
         if (out_bits) *out_bits = e->bits;
         return true;
      }
   }
   return false;
}

/* Apply pre-read safe RxPDO seeds in-memory (0 SDO calls, 0ms delay). */
static void apply_rxpdo_seeds(bus_t *b, int pos) {
   if (b->fixture_mode || !b->ctx || pos < 1 || pos > b->ctx->slavecount) return;
   pdo_layout_t lay = b->out_layout[pos];
   ec_slavet *sl = &b->ctx->slavelist[pos];
   uint8_t *image = sl->outputs;
   size_t img_len = sl->Obytes ? sl->Obytes : (sl->Obits + 7U) / 8U;
   if (!lay.valid || !image || img_len == 0) return;
   for (int i = 0; i < b->rxpdo_count[pos]; i++) {
      const rxpdo_entry_t *e = &b->rxpdo_entries[pos][i];
      if (!e->has_seed) continue;
      if (e->bit_offset + e->bits <= lay.total_bits &&
          (size_t)(lay.start_bit + e->bit_offset + e->bits) <= img_len * 8) {
         write_bits_le(image, img_len, lay.start_bit + e->bit_offset, e->bits, e->seed_val);
      }
   }
}

static bool write_rxpdo_and_enter_op(bus_t *b, int pos, int bit_offset, int bits,
                                     const uint8_t *wdata, int wlen, bool is_cia402_cw,
                                     char *err, size_t err_len) {
   bool was_cyclic = b->cyclic;
   bool pre_op_fault = true; /* Default conservative: only auto-clear if proven fault-free before OP */
   if (!b->output_owner[pos] && is_cia402_cw && !b->fixture_mode && b->ctx) {
      uint32_t pre_sw = 0;
      if (sdo_read_uint(b->ctx, (uint16_t)pos, 0x6041, 0, &pre_sw)) {
         pre_op_fault = ((pre_sw & 0x0008U) != 0);
      }
   }
   if (!was_cyclic && !b->fixture_mode && b->ctx) {
      /* Pre-load RxPDO maps & safe seed values while still in PRE-OP (before SM watchdog starts) */
      for (int p = 1; p <= b->ctx->slavecount; p++) {
         load_rxpdo_cache(b, p);
      }
   }
   if (!bus_start_pdo(b, err, err_len)) {
      snprintf(b->fault, sizeof(b->fault), "%s", err[0] ? err : "Could not configure process data");
      bus_close(b);
      return false;
   }
   if (!was_cyclic && !b->fixture_mode) {
      for (int p = 1; p <= b->ctx->slavecount; p++) {
         apply_rxpdo_seeds(b, p);
      }
   }

   pdo_layout_t lay = b->out_layout[pos];
   uint8_t *image = NULL;
   size_t img_len = 0;
   if (b->fixture_mode) {
      image = b->fx_output;
      img_len = 1;
   } else {
      ec_slavet *sl = &b->ctx->slavelist[pos];
      image = sl->outputs;
      img_len = sl->Obytes ? sl->Obytes : (sl->Obits + 7U) / 8U;
   }
   if (!lay.valid || !image || bit_offset < 0 ||
       bit_offset + bits > lay.total_bits ||
       (size_t)(lay.start_bit + bit_offset + bits) > img_len * 8) {
      snprintf(err, err_len, "PDO mapping extends beyond the device process image");
      return false;
   }

   uint64_t mask = (bits == 64) ? ~0ULL : ((1ULL << bits) - 1ULL);
   uint64_t val = 0;
   for (int i = 0; i < wlen && i < 8; i++) val |= ((uint64_t)wdata[i] << (8 * i));
   if (val > mask) {
      snprintf(err, err_len, "Value is too wide for the PDO");
      return false;
   }

   /* Transition slave cleanly to OP with safe seeded outputs BEFORE applying the new command value
    * (prevents CiA 402 drives from faulting when Controlword is non-zero on the SAFE-OP->OP edge). */
   if (!b->output_owner[pos]) {
      if (b->fixture_mode) {
         write_bits_le(image, img_len, lay.start_bit + bit_offset, bits, val);
         b->fx_state = EC_STATE_OPERATIONAL;
      } else {
         if (!bus_exchange(b, err, err_len)) {
            snprintf(b->fault, sizeof(b->fault), "%s", err);
            bus_close(b);
            return false;
         }
         b->ctx->slavelist[pos].state = EC_STATE_OPERATIONAL;
         ecx_writestate(b->ctx, (uint16_t)pos);
         bool reached = false;
         for (int tries = 0; tries < 60; tries++) {
            if (!bus_exchange(b, err, err_len)) {
               snprintf(b->fault, sizeof(b->fault), "%s", err);
               bus_close(b);
               return false;
            }
            if (ecx_statecheck(b->ctx, (uint16_t)pos, EC_STATE_OPERATIONAL, 10000) == EC_STATE_OPERATIONAL) {
               reached = true;
               break;
            }
            sleep_ms(CYCLIC_PERIOD_MS);
         }
         if (!reached) {
            ecx_readstate(b->ctx);
            ec_slavet *sl = &b->ctx->slavelist[pos];
            fprintf(stderr, "ecat-worker: slave %d refused OP state=0x%02X al=0x%04X (%s)\n",
                    pos, sl->state, sl->ALstatuscode, ec_ALstatuscode2string(sl->ALstatuscode));
            snprintf(err, err_len, "Slave refused OP for the requested output (state 0x%02X AL 0x%04X)",
                     sl->state, sl->ALstatuscode);
            snprintf(b->fault, sizeof(b->fault), "%s", err);
            bus_close(b);
            return false;
         }
         /* Settle in OP before applying the command value (longer for Fault Reset so bit-7=0 is latched) */
         int settle = (is_cia402_cw && val == 0x0080U) ? 12 : 4;
         for (int s = 0; s < settle; s++) {
            if (!bus_exchange(b, err, err_len)) {
               snprintf(b->fault, sizeof(b->fault), "%s", err);
               bus_close(b);
               return false;
            }
            sleep_ms(CYCLIC_PERIOD_MS);
         }
         /* If drive was fault-free before OP and tripped a transient PRE-OP->OP sync fault on entry,
          * clear that entry fault cleanly (0x80 -> 0x00) only when applying a non-energizing command. */
         if (is_cia402_cw && !pre_op_fault && (val == 0 || val == 6)) {
            uint32_t post_sw = 0;
            if (sdo_read_uint(b->ctx, (uint16_t)pos, 0x6041, 0, &post_sw) && (post_sw & 0x0008U)) {
               write_bits_le(image, img_len, lay.start_bit + bit_offset, bits, 0x0080U);
               for (int r = 0; r < 3; r++) { bus_exchange(b, err, err_len); sleep_ms(CYCLIC_PERIOD_MS); }
               write_bits_le(image, img_len, lay.start_bit + bit_offset, bits, 0x0000U);
               for (int r = 0; r < 3; r++) { bus_exchange(b, err, err_len); sleep_ms(CYCLIC_PERIOD_MS); }
            }
         }
      }
      b->output_owner[pos] = true;
   }

   write_bits_le(image, img_len, lay.start_bit + bit_offset, bits, val);
   /* Exchange two cycles so the slave processes the updated RxPDO before any immediate SDO readback */
   for (int c = 0; c < 2; c++) {
      if (!bus_exchange(b, err, err_len)) {
         snprintf(b->fault, sizeof(b->fault), "%s", err);
         bus_close(b);
         return false;
      }
      if (!b->fixture_mode) sleep_ms(CYCLIC_PERIOD_MS);
   }
   /* For CiA 402 Fault Reset (0x0080 = 128), hold bit 7 high for ~100ms so any CiA 402 drive
    * latches the rising edge and clears the fault cleanly before the next 6 -> 7 -> 15 command. */
   if (is_cia402_cw && val == 0x0080U && !b->fixture_mode) {
      for (int c = 0; c < 10; c++) {
         if (!bus_exchange(b, err, err_len)) {
            snprintf(b->fault, sizeof(b->fault), "%s", err);
            bus_close(b);
            return false;
         }
         sleep_ms(CYCLIC_PERIOD_MS);
      }
   }
   return true;
}

/* =========================================================================
 * Command Handlers
 * ========================================================================= */

static void append_identity_json(sbuf_t *sb, int pos, const char *name, uint32_t man, uint32_t id, uint32_t rev) {
   char num[128];
   sb_append(sb, "{\"position\":");
   snprintf(num, sizeof(num), "%d", pos);
   sb_append(sb, num);
   sb_append(sb, ",\"name\":");
   sb_append_json_str(sb, name);
   snprintf(num, sizeof(num), ",\"vendorId\":%" PRIu32 ",\"productCode\":%" PRIu32 ",\"revision\":%" PRIu32 "}", man, id, rev);
   sb_append(sb, num);
}

static bool handle_interfaces(bus_t *b, sbuf_t *out, char *err, size_t err_len) {
   if (b->fixture_mode) {
      sb_append(out, "{\"interfaces\":[{\"name\":\"fixture0\",\"description\":\"Fixture\"}]}");
      return true;
   }
   if (!ensure_npcap_loaded(err, err_len)) return false;
   ec_adaptert *adapters = ec_find_adapters();
   sb_append(out, "{\"interfaces\":[");
   bool first = true;
   for (ec_adaptert *a = adapters; a != NULL; a = a->next) {
      if (!first) sb_append(out, ",");
      first = false;
      sb_append(out, "{\"name\":");
      sb_append_json_str(out, a->name);
      sb_append(out, ",\"description\":");
      sb_append_json_str(out, a->desc[0] ? a->desc : a->name);
      sb_append(out, "}");
   }
   sb_append(out, "]}");
   ec_free_adapters(adapters);
   return true;
}

static bool handle_scan(bus_t *b, sbuf_t *out) {
   sb_append(out, "{\"slaves\":[");
   if (b->fixture_mode) {
      append_identity_json(out, 1, "I/O fixture", 5, 10, 1);
   } else {
      for (int i = 1; i <= b->ctx->slavecount; i++) {
         if (i > 1) sb_append(out, ",");
         ec_slavet *sl = &b->ctx->slavelist[i];
         append_identity_json(out, i, sl->name, sl->eep_man, sl->eep_id, sl->eep_rev);
      }
   }
   sb_append(out, "]}");
   return true;
}

typedef struct {
   uint16_t index;
   uint8_t sub;
   char name[EC_MAXNAME + 1];
   const char *wire;
} coe_entry_t;

static bool handle_directory(bus_t *b, int pos, sbuf_t *out, char *err, size_t err_len) {
   if (b->cyclic) {
      snprintf(err, err_len, "Disconnect live monitoring before scanning the object dictionary");
      return false;
   }
   if (b->fixture_mode) {
      sb_append(out,
                "{\"points\":[{\"name\":\"Setpoint\",\"access\":\"read-write\","
                "\"driverFields\":{\"area\":\"sdo\",\"index\":8192,\"subindex\":0,\"wireType\":\"UINT16\"}}],"
                "\"skipped\":0}");
      return true;
   }

   ec_ODlistt *odlist = (ec_ODlistt *)calloc(1, sizeof(ec_ODlistt));
   ec_OElistt *oelist = (ec_OElistt *)calloc(1, sizeof(ec_OElistt));
   if (!odlist || !oelist) {
      free(odlist);
      free(oelist);
      snprintf(err, err_len, "Out of memory reading object dictionary");
      return false;
   }

   /* Dynamic array of discovered CoE entries for PDO cross-reference */
   size_t coe_cap = 256, coe_len = 0;
   coe_entry_t *coes = (coe_entry_t *)malloc(coe_cap * sizeof(coe_entry_t));
   int skipped = 0;

   sb_append(out, "{\"points\":[");
   bool first = true;

   if (ecx_readODlist(b->ctx, (uint16_t)pos, odlist) > 0) {
      for (uint16_t i = 0; i < odlist->Entries; i++) {
         ecx_readODdescription(b->ctx, i, odlist);
         memset(oelist, 0, sizeof(*oelist));
         if (ecx_readOE(b->ctx, i, odlist, oelist) <= 0 && oelist->Entries == 0) {
            skipped++;
            continue;
         }
         int n_sub = (int)odlist->MaxSub[i] + 1;
         if (n_sub > EC_MAXOELIST) n_sub = EC_MAXOELIST;
         for (int sub = 0; sub < n_sub; sub++) {
            const char *wire = coe_wire_type(oelist->DataType[sub]);
            uint16_t acc = oelist->ObjAccess[sub];
            bool readable = (acc & 0x07) != 0;
            bool writable = (acc & 0x38) != 0;
            if (!wire || (!readable && !writable)) {
               skipped++;
               continue;
            }
            const char *ename = oelist->Name[sub][0] ? oelist->Name[sub] : odlist->Name[i];
            const char *access_str = (readable && writable) ? "read-write" : (readable ? "read" : "write");
            char num[128];

            if (!first) sb_append(out, ",");
            first = false;
            sb_append(out, "{\"name\":");
            sb_append_json_str(out, ename);
            sb_append(out, ",\"access\":");
            sb_append_json_str(out, access_str);
            snprintf(num, sizeof(num), ",\"driverFields\":{\"area\":\"sdo\",\"index\":%u,\"subindex\":%d,\"wireType\":",
                     (unsigned)odlist->Index[i], sub);
            sb_append(out, num);
            sb_append_json_str(out, wire);
            sb_append(out, "}}");

            if (coes) {
               if (coe_len >= coe_cap) {
                  coe_cap *= 2;
                  coe_entry_t *nc = (coe_entry_t *)realloc(coes, coe_cap * sizeof(coe_entry_t));
                  if (nc) coes = nc;
               }
               if (coe_len < coe_cap) {
                  coes[coe_len].index = odlist->Index[i];
                  coes[coe_len].sub = (uint8_t)sub;
                  snprintf(coes[coe_len].name, sizeof(coes[coe_len].name), "%s", ename);
                  coes[coe_len].wire = wire;
                  coe_len++;
               }
            }
         }
      }
   }

   /* Walk active SM PDO assignments (0x1C13 input, 0x1C12 output) preserving padding bits */
   const struct { const char *area; const char *access; uint16_t assign; } dirs[2] = {
      {"input", "read", 0x1C13},
      {"output", "write", 0x1C12},
   };
   for (int d = 0; d < 2; d++) {
      uint32_t n_slots = 0;
      if (!sdo_read_uint(b->ctx, (uint16_t)pos, dirs[d].assign, 0, &n_slots)) continue;
      int bit_offset = 0;
      for (uint32_t slot = 1; slot <= n_slots && slot <= 64; slot++) {
         uint32_t pdo_idx = 0;
         if (!sdo_read_uint(b->ctx, (uint16_t)pos, dirs[d].assign, (uint8_t)slot, &pdo_idx)) break;
         uint32_t n_entries = 0;
         if (!sdo_read_uint(b->ctx, (uint16_t)pos, (uint16_t)pdo_idx, 0, &n_entries)) continue;
         for (uint32_t sub = 1; sub <= n_entries && sub <= 255; sub++) {
            uint32_t entry = 0;
            if (!sdo_read_uint(b->ctx, (uint16_t)pos, (uint16_t)pdo_idx, (uint8_t)sub, &entry)) continue;
            uint16_t e_idx = (uint16_t)(entry >> 16);
            uint8_t e_sub = (uint8_t)((entry >> 8) & 0xFF);
            int width = (int)(entry & 0xFF);
            if (e_idx != 0 && coes) {
               for (size_t k = 0; k < coe_len; k++) {
                  if (coes[k].index == e_idx && coes[k].sub == e_sub) {
                     if (strcmp(coes[k].wire, "STRING") != 0 && scalar_bits(coes[k].wire) == width) {
                        char num[192];
                        if (!first) sb_append(out, ",");
                        first = false;
                        sb_append(out, "{\"name\":");
                        sb_append_json_str(out, coes[k].name);
                        sb_append(out, ",\"access\":");
                        sb_append_json_str(out, dirs[d].access);
                        snprintf(num, sizeof(num),
                                 ",\"driverFields\":{\"area\":\"%s\",\"index\":%u,\"subindex\":%u,\"bitOffset\":%d,\"wireType\":",
                                 dirs[d].area, (unsigned)e_idx, (unsigned)e_sub, bit_offset);
                        sb_append(out, num);
                        sb_append_json_str(out, coes[k].wire);
                        sb_append(out, "}}");
                     }
                     break;
                  }
               }
            }
            bit_offset += width;
         }
      }
   }

   char tail[64];
   snprintf(tail, sizeof(tail), "],\"skipped\":%d}", skipped);
   sb_append(out, tail);

   free(coes);
   free(odlist);
   free(oelist);
   return true;
}

static bool handle_point(bus_t *b, int pos, const request_t *req, bool is_write, sbuf_t *out, char *err, size_t err_len) {
   uint8_t wdata[MAX_SDO_BYTES];
   int wlen = 0;
   if (is_write) {
      wlen = parse_hex_bytes(req->hex, wdata, sizeof(wdata));
      if (wlen < 0) {
         snprintf(err, err_len, "Invalid hex payload");
         return false;
      }
   }

   /* SDO path */
   if (strcmp(req->area, "sdo") == 0) {
      if (!is_write) {
         if (b->fixture_mode) {
            if (req->index == 0x2000 && req->subindex == 0) {
               sb_append(out, "\"");
               sb_append_hex(out, b->fx_sdo_2000, 2);
               sb_append(out, "\"");
               return true;
            }
            snprintf(err, err_len, "No object");
            return false;
         }
         uint8_t rbuf[MAX_SDO_BYTES];
         int rsz = sizeof(rbuf);
         int wkc = 0;
         uint32_t abort_code = 0;
         int etype = -1;
         ec_errort e;
         for (int tries = 0; tries < 3; tries++) {
            while (ecx_poperror(b->ctx, &e)) {}
            rsz = sizeof(rbuf);
            abort_code = 0;
            etype = -1;
            wkc = ecx_SDOread(b->ctx, (uint16_t)pos, (uint16_t)req->index, (uint8_t)req->subindex,
                              FALSE, &rsz, rbuf, SDO_TIMEOUT_US);
            if (wkc > 0) break;
            bool real_sdo_abort = false;
            while (ecx_poperror(b->ctx, &e)) {
               if (e.Slave == (uint16_t)pos || e.Slave == 0) {
                  abort_code = (uint32_t)e.AbortCode;
                  etype = (int)e.Etype;
                  if (e.Etype == EC_ERR_TYPE_SDO_ERROR) real_sdo_abort = true;
               }
            }
            if (real_sdo_abort) break;
            sleep_ms(12);
         }
         if (wkc <= 0) {
            if (etype == EC_ERR_TYPE_SDO_ERROR && abort_code)
               snprintf(err, err_len, "SDO read aborted at 0x%04X:%d (0x%08X)", req->index, req->subindex, (unsigned)abort_code);
            else
               snprintf(err, err_len, "SDO read failed at 0x%04X:%d (wkc=%d type=%d)", req->index, req->subindex, wkc, etype);
            return false;
         }
         sb_append(out, "\"");
         sb_append_hex(out, rbuf, (size_t)rsz);
         sb_append(out, "\"");
         return true;
      } else {
         bool changes_map = (req->index >= 0x1600 && req->index <= 0x1BFF) ||
                            (req->index >= 0x1C10 && req->index <= 0x1C2F);
         if (changes_map && b->cyclic) {
            snprintf(err, err_len, "Disconnect cyclic I/O before changing the PDO assignment");
            return false;
         }
         if (b->fixture_mode) {
            if (req->index == 0x2000 && req->subindex == 0 && wlen == 2) {
               memcpy(b->fx_sdo_2000, wdata, 2);
               sb_append(out, "null");
               return true;
            }
            snprintf(err, err_len, "No object");
            return false;
         }
         /* Generic CiA 402 / CoE RxPDO bridge:
          * When writing CiA 402 Controlword (0x6040:0) or any process object (0x6000-0x9FFF)
          * mapped in this slave's active RxPDO (0x1C12) while cyclic PDO is active, update the
          * RxPDO image and bring the slave to OP so strict CiA 402 drives (Flexem, Delta,
          * Inovance, Beckhoff, WECON, etc.) execute the command immediately. */
         if (req->index >= 0x6000 && req->index <= 0x9FFF &&
             (b->cyclic || (req->index == 0x6040 && req->subindex == 0))) {
            int rx_bit_off = 0, rx_bits = 0;
            if (find_rxpdo_entry(b, pos, req->index, req->subindex, &rx_bit_off, &rx_bits)) {
               bool is_cw = (req->index == 0x6040 && req->subindex == 0);
               if (!write_rxpdo_and_enter_op(b, pos, rx_bit_off, rx_bits, wdata, wlen, is_cw, err, err_len)) {
                  return false;
               }
               sb_append(out, "null");
               return true;
            }
         }
         int wkc = 0;
         uint32_t wabort = 0;
         int wetype = -1;
         ec_errort we;
         for (int tries = 0; tries < 2; tries++) {
            while (ecx_poperror(b->ctx, &we)) {}
            wabort = 0;
            wetype = -1;
            wkc = ecx_SDOwrite(b->ctx, (uint16_t)pos, (uint16_t)req->index, (uint8_t)req->subindex,
                               FALSE, wlen, wdata, SDO_TIMEOUT_US);
            if (wkc > 0) break;
            bool real_sdo_abort = false;
            while (ecx_poperror(b->ctx, &we)) {
               if (we.Slave == (uint16_t)pos || we.Slave == 0) {
                  wabort = (uint32_t)we.AbortCode;
                  wetype = (int)we.Etype;
                  if (we.Etype == EC_ERR_TYPE_SDO_ERROR) real_sdo_abort = true;
               }
            }
            if (real_sdo_abort) break;
            sleep_ms(12);
         }
         if (wkc <= 0) {
            if (wetype == EC_ERR_TYPE_SDO_ERROR && wabort)
               snprintf(err, err_len, "SDO write aborted at 0x%04X:%d (0x%08X)", req->index, req->subindex, (unsigned)wabort);
            else
               snprintf(err, err_len, "SDO write failed at 0x%04X:%d", req->index, req->subindex);
            return false;
         }
         if (changes_map) {
            b->verified_count = 0;
            b->rxpdo_loaded[pos] = false;
         }
         sb_append(out, "null");
         return true;
      }
   }

   /* PDO path (input / output) */
   bool is_output = (strcmp(req->area, "output") == 0);
   bool is_input = (strcmp(req->area, "input") == 0);
   if (!is_output && !is_input) {
      snprintf(err, err_len, "Unsupported EtherCAT area");
      return false;
   }
   int bits = scalar_bits(req->wire_type);
   if (bits <= 0) {
      snprintf(err, err_len, "Unsupported PDO wire type");
      return false;
   }

   if (req->has_index) {
      if (!is_pdo_verified(b, pos, is_output, req->index, req->subindex, req->bit_offset, bits)) {
         if (!check_pdo_address(b, pos, req, bits, err, err_len)) return false;
         mark_pdo_verified(b, pos, is_output, req->index, req->subindex, req->bit_offset, bits);
      }
   }

   if (!bus_start_pdo(b, err, err_len)) {
      snprintf(b->fault, sizeof(b->fault), "%s", err[0] ? err : "Could not configure process data");
      bus_close(b);
      return false;
   }

   pdo_layout_t lay = is_output ? b->out_layout[pos] : b->in_layout[pos];
   uint8_t *image = NULL;
   size_t img_len = 0;
   if (b->fixture_mode) {
      image = is_output ? b->fx_output : b->fx_input;
      img_len = 1;
   } else {
      ec_slavet *sl = &b->ctx->slavelist[pos];
      image = is_output ? sl->outputs : sl->inputs;
      img_len = is_output ? (sl->Obytes ? sl->Obytes : (sl->Obits + 7U) / 8U)
                          : (sl->Ibytes ? sl->Ibytes : (sl->Ibits + 7U) / 8U);
   }

   if (!lay.valid || !image || req->bit_offset < 0 ||
       req->bit_offset + bits > lay.total_bits ||
       (size_t)(lay.start_bit + req->bit_offset + bits) > img_len * 8) {
      snprintf(err, err_len, "PDO mapping extends beyond the device process image");
      return false;
   }

   int bit_pos = lay.start_bit + req->bit_offset;
   uint64_t mask = (bits == 64) ? ~0ULL : ((1ULL << bits) - 1ULL);

   if (!is_write) {
      if (!is_input) {
         snprintf(err, err_len, "Read feedback from an input PDO");
         return false;
      }
      uint64_t val = read_bits_le(image, img_len, bit_pos, bits);
      uint8_t out_bytes[8];
      int nbytes = (bits + 7) / 8;
      for (int i = 0; i < nbytes; i++) out_bytes[i] = (uint8_t)((val >> (8 * i)) & 0xFF);
      sb_append(out, "\"");
      sb_append_hex(out, out_bytes, (size_t)nbytes);
      sb_append(out, "\"");
      return true;
   }

   if (!is_output) {
      snprintf(err, err_len, "Input PDOs are read-only");
      return false;
   }

   uint64_t val = 0;
   for (int i = 0; i < wlen && i < 8; i++) val |= ((uint64_t)wdata[i] << (8 * i));
   if (val > mask) {
      snprintf(err, err_len, "Value is too wide for the PDO");
      return false;
   }

   write_bits_le(image, img_len, bit_pos, bits, val);
   if (!bus_exchange(b, err, err_len)) {
      snprintf(b->fault, sizeof(b->fault), "%s", err);
      bus_close(b);
      return false;
   }

   if (!b->output_owner[pos]) {
      if (b->fixture_mode) {
         b->fx_state = EC_STATE_OPERATIONAL;
      } else {
         b->ctx->slavelist[pos].state = EC_STATE_OPERATIONAL;
         ecx_writestate(b->ctx, (uint16_t)pos);
         bool reached = false;
         for (int tries = 0; tries < 60; tries++) {
            if (!bus_exchange(b, err, err_len)) {
               snprintf(b->fault, sizeof(b->fault), "%s", err);
               bus_close(b);
               return false;
            }
            if (ecx_statecheck(b->ctx, (uint16_t)pos, EC_STATE_OPERATIONAL, 10000) == EC_STATE_OPERATIONAL) {
               reached = true;
               break;
            }
            sleep_ms(CYCLIC_PERIOD_MS);
         }
         if (!reached) {
            ecx_readstate(b->ctx);
            ec_slavet *sl = &b->ctx->slavelist[pos];
            fprintf(stderr, "ecat-worker: slave %d refused OP state=0x%02X al=0x%04X (%s)\n",
                    pos, sl->state, sl->ALstatuscode, ec_ALstatuscode2string(sl->ALstatuscode));
            snprintf(err, err_len, "Slave refused OP for the requested output (state 0x%02X AL 0x%04X)",
                     sl->state, sl->ALstatuscode);
            snprintf(b->fault, sizeof(b->fault), "%s", err);
            bus_close(b);
            return false;
         }
      }
      b->output_owner[pos] = true;
   }

   if (!bus_exchange(b, err, err_len)) {
      snprintf(b->fault, sizeof(b->fault), "%s", err);
      bus_close(b);
      return false;
   }

   sb_append(out, "null");
   return true;
}

static bool dispatch_request(bus_t *b, const request_t *req, sbuf_t *out, char *err, size_t err_len) {
   if (req->has_deadline && now_epoch_ms() >= req->deadline) {
      snprintf(err, err_len, "EtherCAT command expired before execution");
      return false;
   }
   b->last_contact_ms = now_mono_ms();

   if (strcmp(req->op, "interfaces") == 0) {
      return handle_interfaces(b, out, err, err_len);
   }

   if (!req->has_interface || !req->interface_name[0]) {
      snprintf(err, err_len, "Select an EtherCAT network interface.");
      return false;
   }

   if (!bus_open(b, req->interface_name, err, err_len)) return false;

   if (strcmp(req->op, "scan") == 0) {
      return handle_scan(b, out);
   }

   int slave_count = b->fixture_mode ? 1 : b->ctx->slavecount;
   int pos = req->position;
   if (!req->has_position || pos < 1 || pos > slave_count) {
      snprintf(err, err_len, "Saved slave position is absent");
      return false;
   }

   const char *sl_name = b->fixture_mode ? "I/O fixture" : b->ctx->slavelist[pos].name;
   uint32_t sl_man = b->fixture_mode ? 5U : b->ctx->slavelist[pos].eep_man;
   uint32_t sl_id  = b->fixture_mode ? 10U : b->ctx->slavelist[pos].eep_id;
   uint32_t sl_rev = b->fixture_mode ? 1U : b->ctx->slavelist[pos].eep_rev;

   if (sl_man != req->vendor_id || sl_id != req->product_code || sl_rev != req->revision) {
      snprintf(err, err_len, "Physical slave identity differs from saved model or revision. Scan again.");
      return false;
   }

   if (strcmp(req->op, "directory") == 0) {
      return handle_directory(b, pos, out, err, err_len);
   }

   if (strcmp(req->op, "release_outputs") == 0) {
      if (b->output_owner[pos]) {
         if (b->fixture_mode) {
            b->fx_state = EC_STATE_SAFE_OP;
            b->fx_output[0] = 0;
            b->output_owner[pos] = false;
         } else {
            b->ctx->slavelist[pos].state = EC_STATE_SAFE_OP;
            ecx_writestate(b->ctx, (uint16_t)pos);
            if (ecx_statecheck(b->ctx, (uint16_t)pos, EC_STATE_SAFE_OP, 100000) != EC_STATE_SAFE_OP) {
               snprintf(err, err_len, "Could not release PDO outputs");
               snprintf(b->fault, sizeof(b->fault), "%s", err);
               bus_close(b);
               return false;
            }
            pdo_layout_t lay = b->out_layout[pos];
            ec_slavet *sl = &b->ctx->slavelist[pos];
            size_t olen = sl->Obytes ? sl->Obytes : (sl->Obits + 7U) / 8U;
            if (lay.valid && sl->outputs) {
               write_bits_le(sl->outputs, olen, lay.start_bit, lay.total_bits, 0);
            }
            b->output_owner[pos] = false;
         }
      }
      sb_append(out, "null");
      return true;
   }

   if (strcmp(req->op, "check") == 0) {
      uint16_t st = b->fixture_mode ? b->fx_state : 0;
      if (!b->fixture_mode) {
         ec_slavet *sl = &b->ctx->slavelist[pos];
         for (int tries = 0; tries < 5; tries++) {
            uint16_t al = 0;
            if (ecx_FPRD(&b->ctx->port, sl->configadr, ECT_REG_ALSTAT, sizeof(al), &al, EC_TIMEOUTRET) > 0) {
               st = etohs(al);
               sl->state = st;
               if (st != 0) break;
            }
            sleep_ms(15);
         }
      }
      if (b->output_owner[pos] && st != EC_STATE_OPERATIONAL) {
         snprintf(err, err_len, "Output slave left OP. Disconnect and check the device.");
         snprintf(b->fault, sizeof(b->fault), "%s", err);
         bus_close(b);
         return false;
      }
      if (st != EC_STATE_PRE_OP && st != EC_STATE_SAFE_OP && st != EC_STATE_OPERATIONAL) {
         snprintf(err, err_len, "Slave offline or faulted, AL state 0x%x", (unsigned)st);
         return false;
      }
      append_identity_json(out, pos, sl_name, sl_man, sl_id, sl_rev);
      return true;
   }

   if (strcmp(req->op, "read") == 0 || strcmp(req->op, "write") == 0) {
      return handle_point(b, pos, req, strcmp(req->op, "write") == 0, out, err, err_len);
   }

   snprintf(err, err_len, "Unknown EtherCAT operation");
   return false;
}

int main(int argc, char **argv) {
   bool fixture_mode = false;
   for (int i = 1; i < argc; i++) {
      if (strcmp(argv[i], "--fixture") == 0) fixture_mode = true;
   }

#ifdef _WIN32
   /* Use binary/unbuffered I/O so JSON lines flush immediately without CR mangling */
   _setmode(_fileno(stdout), _O_BINARY);
   setvbuf(stdout, NULL, _IONBF, 0);
   timeBeginPeriod(1);
#else
   setvbuf(stdout, NULL, _IOLBF, 0);
#endif

   q_init(&g_queue);

#ifdef _WIN32
   HANDLE thr = (HANDLE)_beginthreadex(NULL, 0, stdin_thread_fn, NULL, 0, NULL);
   if (!thr) {
      fprintf(stderr, "Failed to start stdin reader thread\n");
      timeEndPeriod(1);
      return 1;
   }
#else
   pthread_t thr;
   if (pthread_create(&thr, NULL, stdin_thread_fn, NULL) != 0) {
      fprintf(stderr, "Failed to start stdin reader thread\n");
      return 1;
   }
#endif

   bus_t bus;
   bus_init(&bus, fixture_mode);

   for (;;) {
      if (bus.cyclic) {
         uint64_t now = now_mono_ms();
         if (now >= bus.next_cycle_ms) {
            char ex_err[256] = {0};
            if (now - bus.last_contact_ms > HEARTBEAT_TIMEOUT_MS) {
               snprintf(bus.fault, sizeof(bus.fault), "EtherCAT host heartbeat expired");
               bus_close(&bus);
            } else if (!bus_exchange(&bus, ex_err, sizeof(ex_err))) {
               snprintf(bus.fault, sizeof(bus.fault), "%s", ex_err);
               bus_close(&bus);
            }
         }
      }

      int wait_ms = -1;
      if (bus.cyclic) {
         uint64_t now = now_mono_ms();
         wait_ms = (bus.next_cycle_ms > now) ? (int)(bus.next_cycle_ms - now) : 0;
      }

      char *line = NULL;
      int rc = q_pop(&g_queue, &line, wait_ms);
      if (rc == 0) continue;
      if (rc < 0) break;

      request_t req;
      sbuf_t res_json;
      sb_init(&res_json);
      char err[512] = {0};

      bool ok = parse_request(line, &req);
      free(line);
      if (!ok) {
         snprintf(err, sizeof(err), "Invalid JSON command");
      } else {
         ok = dispatch_request(&bus, &req, &res_json, err, sizeof(err));
      }

      sbuf_t reply;
      sb_init(&reply);
      char hdr[64];
      snprintf(hdr, sizeof(hdr), "{\"id\":%" PRId64 ",", req.id);
      sb_append(&reply, hdr);
      if (ok && !res_json.oom) {
         sb_append(&reply, "\"result\":");
         sb_append(&reply, res_json.len ? res_json.buf : "null");
      } else {
         sb_append(&reply, "\"error\":");
         sb_append_json_str(&reply, err[0] ? err : "EtherCAT worker error");
      }
      sb_append(&reply, "}\n");
      fwrite(reply.buf, 1, reply.len, stdout);
      fflush(stdout);

      sb_free(&res_json);
      sb_free(&reply);
   }

   bus_close(&bus);
#ifdef _WIN32
   CloseHandle(thr);
   timeEndPeriod(1);
#else
   pthread_detach(thr);
#endif
   return 0;
}
