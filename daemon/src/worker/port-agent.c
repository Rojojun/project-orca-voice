// JVM이 "아무 포트나"(0번) 달라고 할 때 정해 둔 묶음 안에서 고르게 하는 JVMTI 에이전트.
//
// 막는 장치가 아니다. 막는 것은 gradle-run.ts가 만드는 샌드박스이고, 그 묶음 밖의 포트는 열지도 닿지도 못한다.
// 커널이 고르는 임시 포트는 미리 알 수 없어 규칙에 적을 수 없으므로, 평범한 빌드가 그 안에서 돌게 돕는 것뿐이다.
//
// -agentpath:<이 파일>=<첫 포트>-<끝 포트>
#include <jvmti.h>
#include <netinet/in.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int first, last;

typedef void (*NetBind)(JNIEnv *, jclass, jobject, jboolean, jboolean, jobject, jint);
typedef void (*PlainBind)(JNIEnv *, jobject, jobject, jint);
typedef void (*DatagramBind)(JNIEnv *, jobject, jint, jobject);
static NetBind net_bind;           // sun.nio.ch.Net: 채널, 그리고 JDK 13부터 ServerSocket
static PlainBind plain_bind;       // java.net.PlainSocketImpl: JDK 12까지의 ServerSocket
static DatagramBind datagram_bind; // java.net.PlainDatagramSocketImpl: JDK 14까지의 DatagramSocket

static int taken(int type, int port) {
  // JVM은 SO_REUSEADDR를 켜므로 *:p와 127.0.0.1:p가 함께 열릴 수 있다. 켜지 않은 소켓으로 먼저 비었는지 본다.
  struct sockaddr_in6 a = {.sin6_len = sizeof a, .sin6_family = AF_INET6, .sin6_port = htons(port), .sin6_addr = in6addr_any};
  int fd = socket(AF_INET6, type, 0), off = 0;
  if (fd < 0) return 0;
  setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &off, sizeof off);
  int bad = bind(fd, (struct sockaddr *)&a, sizeof a) != 0;
  close(fd);
  return bad;
}

/** 묶음 안의 빈 포트로 해 보고, 실패하면 다음 것으로 넘어간다. 다 안 되면 마지막 오류를 그대로 둔다. */
#define PICK(call)                                                                  \
  do {                                                                              \
    int n = last - first + 1, start = (int)arc4random_uniform((unsigned)n), i;      \
    for (i = 0; i < n; i++) {                                                       \
      port = first + (start + i) % n;                                               \
      if (i < n - 1 && (taken(SOCK_STREAM, port) || taken(SOCK_DGRAM, port))) continue; \
      call;                                                                         \
      if (i == n - 1 || !(*env)->ExceptionCheck(env)) return;                       \
      (*env)->ExceptionClear(env);                                                  \
    }                                                                               \
  } while (0)

static void JNICALL on_net(JNIEnv *env, jclass c, jobject fd, jboolean v6, jboolean excl, jobject addr, jint port) {
  if (port != 0) net_bind(env, c, fd, v6, excl, addr, port);
  else PICK(net_bind(env, c, fd, v6, excl, addr, port));
}
static void JNICALL on_plain(JNIEnv *env, jobject self, jobject addr, jint port) {
  if (port != 0) plain_bind(env, self, addr, port);
  else PICK(plain_bind(env, self, addr, port));
}
static void JNICALL on_datagram(JNIEnv *env, jobject self, jint port, jobject addr) {
  if (port != 0) datagram_bind(env, self, port, addr);
  else PICK(datagram_bind(env, self, port, addr));
}

static void JNICALL on_native(jvmtiEnv *ti, JNIEnv *env, jthread thread, jmethodID method, void *address, void **replace) {
  jclass owner;
  char *cls = NULL, *name = NULL, *sig = NULL;
  if ((*ti)->GetMethodName(ti, method, &name, &sig, NULL) != JVMTI_ERROR_NONE) return;
  if ((strcmp(name, "bind0") == 0 || strcmp(name, "socketBind") == 0) && (*ti)->GetMethodDeclaringClass(ti, method, &owner) == JVMTI_ERROR_NONE &&
      (*ti)->GetClassSignature(ti, owner, &cls, NULL) == JVMTI_ERROR_NONE) {
    if (strcmp(cls, "Lsun/nio/ch/Net;") == 0 && strcmp(sig, "(Ljava/io/FileDescriptor;ZZLjava/net/InetAddress;I)V") == 0) {
      net_bind = (NetBind)address;
      *replace = (void *)on_net;
    } else if (strcmp(cls, "Ljava/net/PlainSocketImpl;") == 0 && strcmp(sig, "(Ljava/net/InetAddress;I)V") == 0) {
      plain_bind = (PlainBind)address;
      *replace = (void *)on_plain;
    } else if (strcmp(cls, "Ljava/net/PlainDatagramSocketImpl;") == 0 && strcmp(sig, "(ILjava/net/InetAddress;)V") == 0) {
      datagram_bind = (DatagramBind)address;
      *replace = (void *)on_datagram;
    }
  }
  (*ti)->Deallocate(ti, (unsigned char *)name);
  (*ti)->Deallocate(ti, (unsigned char *)sig);
  if (cls) (*ti)->Deallocate(ti, (unsigned char *)cls);
}

/** 실패해도 JVM은 그대로 띄운다. 포트를 열지 못한다는 오류가 이유를 알려 준다. */
JNIEXPORT jint JNICALL Agent_OnLoad(JavaVM *vm, char *options, void *reserved) {
  jvmtiEnv *ti;
  jvmtiCapabilities can = {.can_generate_native_method_bind_events = 1};
  jvmtiEventCallbacks on = {.NativeMethodBind = on_native};
  char *dash = options ? strchr(options, '-') : NULL;
  if (!dash) return JNI_OK;
  first = atoi(options);
  last = atoi(dash + 1);
  if (first <= 0 || last < first || last > 65535) return JNI_OK;
  if ((*vm)->GetEnv(vm, (void **)&ti, JVMTI_VERSION_1_2) != JNI_OK) return JNI_OK;
  if ((*ti)->AddCapabilities(ti, &can) != JVMTI_ERROR_NONE) return JNI_OK;
  (*ti)->SetEventCallbacks(ti, &on, sizeof on);
  (*ti)->SetEventNotificationMode(ti, JVMTI_ENABLE, JVMTI_EVENT_NATIVE_METHOD_BIND, NULL);
  return JNI_OK;
}
