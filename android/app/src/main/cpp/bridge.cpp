#include <jni.h>
#include <node.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <string>
extern "C" JNIEXPORT void JNICALL
Java_com_sequelbox_agentcall_NodeService_startNode(JNIEnv* env, jclass, jstring jdir) {
  const char* c = env->GetStringUTFChars(jdir, nullptr);
  std::string dir(c);
  env->ReleaseStringUTFChars(jdir, c);
  chdir(dir.c_str());                       // data/ and recordings/ are created here
  setenv("TMPDIR", dir.c_str(), 1);
  std::string script = dir + "/server/index.js";
  static char args[1024];                   // libuv needs one contiguous block
  strcpy(args, "node");
  strcpy(args + 5, script.c_str());
  char* argv[] = { args, args + 5 };
  node::Start(2, argv);
}
