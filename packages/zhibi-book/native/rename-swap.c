/*
 * 原子交换 helper：renameatx_np(..., RENAME_SWAP) 在 Darwin/APFS 上原子交换两个
 * 同卷路径。成功返回 0 时，stage 路径持有被换出的旧版本，official 持有新版本。
 * 非 Darwin 平台明确失败（EX_UNAVAILABLE），绝不退化为覆盖式 rename。
 */
#include <stdio.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <string.h>
#include <sys/stat.h>

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: %s <stage> <official>\n", argv[0]);
    return 64;
  }

#ifdef __APPLE__
  /* 调用方完成哈希检查到进入 helper 之间，任一端仍可能被换成链接。 */
  for (int i = 1; i <= 2; ++i) {
    struct stat st;
    if (lstat(argv[i], &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink != 1) {
      fprintf(stderr, "swap requires two single-link regular files\n");
      return 74;
    }
  }
  if (renameatx_np(AT_FDCWD, argv[1], AT_FDCWD, argv[2], RENAME_SWAP) != 0) {
    fprintf(stderr, "renameatx_np RENAME_SWAP failed: %s\n", strerror(errno));
    return 74;
  }
  if (printf("swapped\n") < 0) {
    return 74;
  }
  return 0;
#else
  fprintf(stderr, "renameatx_np RENAME_SWAP is only available on Darwin\n");
  return 69;
#endif
}
