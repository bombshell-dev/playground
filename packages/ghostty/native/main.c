#include <stdbool.h>
#include <stdio.h>
#include <string.h>

extern int render(char **argv, bool all_frames, bool pointer, const unsigned char *input, size_t len);

int main(int argc, char **argv) {
    bool all_frames = false, pointer = false;
    for (int i = 1; i < argc; ++i) {
        if (!strcmp(argv[i], "--frames")) all_frames = true;
        else if (!strcmp(argv[i], "--pointer")) pointer = true;
        else return 2;
    }
    static unsigned char input[8 * 1024 * 1024 + 1];
    size_t len = fread(input, 1, sizeof input, stdin);
    if (ferror(stdin) || len == sizeof input) return 2;
    return render(argv, all_frames, pointer, input, len);
}

bool write_frame(const void *data, size_t len) {
    return fwrite(data, 1, len, stdout) == len;
}
