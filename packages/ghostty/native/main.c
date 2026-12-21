#include <stdbool.h>
#include <stdio.h>
#include <string.h>

extern int render(char **argv, bool all_frames, bool pointer, unsigned scale, const unsigned char *input, size_t len);

int main(int argc, char **argv) {
    bool all_frames = false, pointer = false;
    unsigned scale = 1;
    for (int i = 1; i < argc; ++i) {
        if (!strcmp(argv[i], "--frames")) all_frames = true;
        else if (!strcmp(argv[i], "--pointer")) pointer = true;
        else if (!strcmp(argv[i], "--scale=2")) scale = 2;
        else return 2;
    }
    static unsigned char input[8 * 1024 * 1024 + 1];
    size_t len = fread(input, 1, sizeof input, stdin);
    if (ferror(stdin) || len == sizeof input) return 2;
    return render(argv, all_frames, pointer, scale, input, len);
}

bool write_frame(const void *data, size_t len) {
    return fwrite(data, 1, len, stdout) == len;
}
