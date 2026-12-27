/**
 * Runtime prelude injected at the top of instrumented C/C++ sources.
 *
 * The prelude prints sentinel records on stdout: `\x1eL<line>` before each
 * statement (only when the line changes, so plain output is attributed to its
 * source line without flooding loops) and `\x1eV<line>\t<name>\t<preview>\t<detail>`
 * from value probes. A trailing `#line 1` keeps compiler diagnostics and
 * runtime line numbers in terms of the user's original file. Stdout is
 * line-buffered so output printed before an infinite loop or crash is not
 * lost in a block buffer. Helpers are file-local / inline so they never leak
 * symbols or trigger unused-function warnings.
 */

export type CLanguage = "c" | "cpp";

const C_PRELUDE = String.raw`#include <stdio.h>
#include <string.h>
static int __easylog_last_line = 0;
__attribute__((constructor)) static void __easylog_init(void) {
  setvbuf(stdout, NULL, _IOLBF, 0);
}
static inline void __easylog_write_escaped(const char *text, size_t limit) {
  size_t count = 0;
  const unsigned char *cursor = (const unsigned char *)(text ? text : "");
  for (; *cursor && count < limit; ++cursor, ++count) {
    switch (*cursor) {
      case '\\': fputs("\\\\", stdout); break;
      case '\n': fputs("\\n", stdout); break;
      case '\r': fputs("\\r", stdout); break;
      case '\t': fputs("\\t", stdout); break;
      default: fputc(*cursor, stdout); break;
    }
  }
}
static inline void __easylog_line(int line) {
  if (line == __easylog_last_line) return;
  __easylog_last_line = line;
  printf("\x1eL%d\n", line);
}
static inline void __easylog_emit_probe(int line, const char *name, const char *detail) {
  size_t length = detail ? strlen(detail) : 0;
  printf("\x1eV%d\t", line);
  __easylog_write_escaped(name ? name : "", (size_t)-1);
  fputc('\t', stdout);
  __easylog_write_escaped(detail ? detail : "", length > 240 ? 240 : length);
  fputc('\t', stdout);
  __easylog_write_escaped(detail ? detail : "", (size_t)-1);
  fputc('\n', stdout);
}
static inline void __easylog_probe_signed(int line, const char *name, long long value) {
  char buffer[64];
  snprintf(buffer, sizeof buffer, "%lld", value);
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_probe_unsigned(int line, const char *name, unsigned long long value) {
  char buffer[64];
  snprintf(buffer, sizeof buffer, "%llu", value);
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_probe_double(int line, const char *name, double value) {
  char buffer[64];
  snprintf(buffer, sizeof buffer, "%.15g", value);
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_probe_long_double(int line, const char *name, long double value) {
  char buffer[96];
  snprintf(buffer, sizeof buffer, "%.15Lg", value);
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_probe_char(int line, const char *name, char value) {
  char buffer[16];
  snprintf(buffer, sizeof buffer, "'%c'", value);
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_probe_bool(int line, const char *name, int value) {
  __easylog_emit_probe(line, name, value ? "true" : "false");
}
static inline void __easylog_probe_string(int line, const char *name, const char *value) {
  __easylog_emit_probe(line, name, value ? value : "NULL");
}
static inline void __easylog_probe_pointer(int line, const char *name, const void *value) {
  char buffer[64];
  if (value) snprintf(buffer, sizeof buffer, "%p", value);
  else snprintf(buffer, sizeof buffer, "NULL");
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_probe_other(int line, const char *name, ...) {
  __easylog_emit_probe(line, name, "<value>");
}
static inline void __easylog_array_probe_bool(int line, const char *name, const _Bool *items, size_t count) {
  char buffer[4096];
  size_t length = 0;
  buffer[length++] = '[';
  for (size_t index = 0; index < count && index < 100; ++index) {
    if (index > 0) { buffer[length++] = ','; buffer[length++] = ' '; }
    length += (size_t)snprintf(buffer + length, sizeof buffer - length, "%s", items[index] ? "true" : "false");
  }
  if (count > 100) length += (size_t)snprintf(buffer + length, sizeof buffer - length, ", …");
  buffer[length++] = ']';
  buffer[length] = '\0';
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_array_probe_char(int line, const char *name, const char *items, size_t count) {
  char buffer[512];
  size_t length = 0;
  for (size_t index = 0; index < count && index < 400 && items[index] != '\0'; ++index) {
    buffer[length++] = items[index];
  }
  buffer[length] = '\0';
  __easylog_emit_probe(line, name, buffer);
}
static inline void __easylog_array_probe_other(int line, const char *name, const void *items, size_t count) {
  (void)items;
  (void)count;
  __easylog_emit_probe(line, name, "<value>");
}
#define __easylog_define_number_array(tag, type, cast, fmt) \
static inline void __easylog_array_probe_##tag(int line, const char *name, const type *items, size_t count) { \
  char buffer[4096]; \
  size_t length = 0; \
  buffer[length++] = '['; \
  for (size_t index = 0; index < count && index < 100; ++index) { \
    if (index > 0) { buffer[length++] = ','; buffer[length++] = ' '; } \
    length += (size_t)snprintf(buffer + length, sizeof buffer - length, fmt, (cast)items[index]); \
  } \
  if (count > 100) length += (size_t)snprintf(buffer + length, sizeof buffer - length, ", …"); \
  buffer[length++] = ']'; \
  buffer[length] = '\0'; \
  __easylog_emit_probe(line, name, buffer); \
}
__easylog_define_number_array(schar, signed char, long long, "%lld")
__easylog_define_number_array(uchar, unsigned char, unsigned long long, "%llu")
__easylog_define_number_array(short, short, long long, "%lld")
__easylog_define_number_array(ushort, unsigned short, unsigned long long, "%llu")
__easylog_define_number_array(int, int, long long, "%lld")
__easylog_define_number_array(uint, unsigned int, unsigned long long, "%llu")
__easylog_define_number_array(long, long, long long, "%lld")
__easylog_define_number_array(ulong, unsigned long, unsigned long long, "%llu")
__easylog_define_number_array(llong, long long, long long, "%lld")
__easylog_define_number_array(ullong, unsigned long long, unsigned long long, "%llu")
__easylog_define_number_array(float, float, double, "%.7g")
__easylog_define_number_array(double, double, double, "%.15g")
__easylog_define_number_array(ldouble, long double, long double, "%.15Lg")
#define __easylog_probe(line, name, value) \
  _Generic((value), \
    _Bool: __easylog_probe_bool, \
    char: __easylog_probe_char, \
    signed char: __easylog_probe_signed, \
    unsigned char: __easylog_probe_unsigned, \
    short: __easylog_probe_signed, \
    unsigned short: __easylog_probe_unsigned, \
    int: __easylog_probe_signed, \
    unsigned int: __easylog_probe_unsigned, \
    long: __easylog_probe_signed, \
    unsigned long: __easylog_probe_unsigned, \
    long long: __easylog_probe_signed, \
    unsigned long long: __easylog_probe_unsigned, \
    float: __easylog_probe_double, \
    double: __easylog_probe_double, \
    long double: __easylog_probe_long_double, \
    char *: __easylog_probe_string, \
    const char *: __easylog_probe_string, \
    void *: __easylog_probe_pointer, \
    const void *: __easylog_probe_pointer, \
    default: __easylog_probe_other \
  )((line), (name), (value))
#define __easylog_probe_ptr(line, name, value) \
  _Generic((value), \
    char *: __easylog_probe_string, \
    const char *: __easylog_probe_string, \
    default: __easylog_probe_pointer \
  )((line), (name), (value))
#define __easylog_probe_array(line, name, arr) \
  _Generic((arr)[0], \
    _Bool: __easylog_array_probe_bool, \
    char: __easylog_array_probe_char, \
    signed char: __easylog_array_probe_schar, \
    unsigned char: __easylog_array_probe_uchar, \
    short: __easylog_array_probe_short, \
    unsigned short: __easylog_array_probe_ushort, \
    int: __easylog_array_probe_int, \
    unsigned int: __easylog_array_probe_uint, \
    long: __easylog_array_probe_long, \
    unsigned long: __easylog_array_probe_ulong, \
    long long: __easylog_array_probe_llong, \
    unsigned long long: __easylog_array_probe_ullong, \
    float: __easylog_array_probe_float, \
    double: __easylog_array_probe_double, \
    long double: __easylog_array_probe_ldouble, \
    default: __easylog_array_probe_other \
  )((line), (name), (arr), sizeof(arr) / sizeof((arr)[0]))
#line 1
`;

const CPP_PRELUDE = String.raw`#include <cstdio>
#include <cstring>
#include <cstddef>
#include <stdio.h>
#include <ostream>
#include <sstream>
#include <string>
#include <type_traits>
#include <utility>
namespace __easylog_detail {
inline int last_line = 0;
struct init_helper {
  init_helper() { std::setvbuf(stdout, nullptr, _IOLBF, 0); }
};
inline init_helper init_instance;
inline void write_escaped(const char *text, std::size_t limit) {
  for (std::size_t index = 0; index < limit && text[index] != '\0'; ++index) {
    const unsigned char ch = static_cast<unsigned char>(text[index]);
    switch (ch) {
      case '\\': std::fputs("\\\\", stdout); break;
      case '\n': std::fputs("\\n", stdout); break;
      case '\r': std::fputs("\\r", stdout); break;
      case '\t': std::fputs("\\t", stdout); break;
      default: std::fputc(ch, stdout); break;
    }
  }
}
inline void emit(int line, const char *name, const std::string &detail) {
  const std::size_t preview = detail.size() > 240 ? 240 : detail.size();
  std::printf("\x1eV%d\t", line);
  write_escaped(name ? name : "", name ? std::strlen(name) : 0);
  std::fputc('\t', stdout);
  write_escaped(detail.data(), preview);
  std::fputc('\t', stdout);
  write_escaped(detail.data(), detail.size());
  std::fputc('\n', stdout);
}
template <typename T, typename = void>
struct streamable : std::false_type {};
template <typename T>
struct streamable<T, decltype(void(std::declval<std::ostream &>() << std::declval<const T &>()))>
    : std::true_type {};
template <typename T>
std::string format(const T &value, std::true_type) {
  std::ostringstream out;
  out.precision(15);
  out << std::boolalpha << value;
  return out.str();
}
template <typename T>
std::string format(const T &, std::false_type) {
  return "<value>";
}
template <typename T, std::size_t N>
std::string format_array(const T (&value)[N]);
template <typename T, std::size_t N>
std::string format_chars(const T (&value)[N]) {
  std::string out;
  for (std::size_t index = 0; index < N && value[index] != '\0'; ++index) {
    out.push_back(static_cast<char>(value[index]));
  }
  return out;
}
template <typename T, std::size_t N>
std::string format_elements(const T (&value)[N]) {
  using Element = std::remove_cv_t<std::remove_extent_t<T>>;
  std::ostringstream out;
  out << '[';
  const std::size_t limit = N > 100 ? 100 : N;
  for (std::size_t index = 0; index < limit; ++index) {
    if (index > 0) out << ", ";
    if constexpr (std::is_array_v<Element>) {
      out << format_array(value[index]);
    } else {
      out << format(value[index], streamable<Element>());
    }
  }
  if (N > limit) out << ", …";
  out << ']';
  return out.str();
}
template <typename T, std::size_t N>
std::string format_array(const T (&value)[N]) {
  if constexpr (std::is_same_v<std::remove_cv_t<std::remove_extent_t<T>>, char>) {
    return format_chars(value);
  } else {
    return format_elements(value);
  }
}
}
inline void __easylog_line(int line) {
  if (line == __easylog_detail::last_line) return;
  __easylog_detail::last_line = line;
  std::printf("\x1eL%d\n", line);
}
template <typename T>
inline void __easylog_probe(int line, const char *name, const T &value) {
  if constexpr (std::is_array_v<T>) {
    __easylog_detail::emit(line, name, __easylog_detail::format_array(value));
  } else {
    __easylog_detail::emit(
        line, name, __easylog_detail::format(value, __easylog_detail::streamable<T>()));
  }
}
#line 1
`;

export function cRuntimePrelude(language: CLanguage): string {
  return language === "cpp" ? CPP_PRELUDE : C_PRELUDE;
}
