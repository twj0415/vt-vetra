#!/usr/bin/env bash
set -euo pipefail

# Run in MSYS2 UCRT64 with GCC, GNU Make, NASM, CMake 3.x, Ninja and pkgconf.
if [[ $# != 1 || ! -d $1 ]]; then
    echo "Usage: bash $0 <extracted source directory>" >&2
    exit 2
fi
root=$(cd "$1" && pwd)
native_root=$(cygpath -m "$root")
prefix="$native_root/prefix"
jobs=${VETRA_MEDIA_JOBS:-8}
export LC_ALL=C CC=gcc CXX=g++

(
    cd "$root/x264-31e19f92f00c7003fa115047ce50978bc98c3a0d"
    ./configure --host=x86_64-w64-mingw32 --prefix="$prefix" \
        --enable-static --disable-cli --disable-opencl --enable-strip
    make -j "$jobs"
    make install-lib-static
)

cmake -S "$native_root/x265-4.1/source" -B "$native_root/build-x265" -G Ninja \
    -DCMAKE_C_COMPILER=gcc -DCMAKE_CXX_COMPILER=g++ \
    -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_BUILD_TYPE=Release \
    -DENABLE_SHARED=OFF -DENABLE_CLI=OFF -DENABLE_LIBNUMA=OFF \
    -DENABLE_LIBVMAF=OFF -DENABLE_HDR10_PLUS=OFF -DSTATIC_LINK_CRT=ON
cmake --build "$native_root/build-x265" --parallel "$jobs"
cmake --install "$native_root/build-x265"
# The static x265 archive still declares GCC's shared exception runtime.
sed -i 's/-lgcc_s\>/-lgcc_eh/g' "$root/prefix/lib/pkgconfig/x265.pc"

cd "$root/ffmpeg-8.0.1"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH=''
./configure --arch=x86_64 --target-os=mingw32 --cc=gcc --cxx=g++ \
    --pkg-config=pkgconf --pkg-config-flags=--static \
    --extra-ldflags='-static -static-libgcc -static-libstdc++' \
    --disable-autodetect --disable-debug --disable-doc --disable-ffplay \
    --enable-gpl --enable-version3 --enable-libx264 --enable-libx265 --extra-version=vetra
make -j "$jobs"
