#!/bin/sh
# The launch of a rocket (sound `salvoLaunch`), made of recordings already shipped (all CC0, see SOURCES.md S012, S037, S094):
# a big shell arriving, played backwards and a third slower, is a motor's roar that draws away; a mortar's thump sets it off.
# Run from the repo root after tools/build.ts; the takes are listed in public/assets/audio/manifest.json by hand.
set -e
D=public/assets/audio/sfx
for i in 0 1 2 3 4; do
  t=$((i % 3))
  ffmpeg -v error -y -i $D/shellArrival_$i.ogg -i $D/mortarTube_$t.ogg -filter_complex \
    "[0:a]areverse,asetrate=48000*0.68,aresample=48000,highpass=f=70,afade=t=in:d=0.04,dynaudnorm=f=100:g=3:m=20:p=0.7,volume='exp(-1.7*t)':eval=frame[a];[1:a]asetrate=48000*0.8,aresample=48000,lowpass=f=900,atrim=0:0.6,afade=t=out:st=0.25:d=0.35,volume=0.55[b];[a][b]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89,afade=t=out:st=1.9:d=0.5,atrim=0:2.4[o]" \
    -map "[o]" -ac 1 -c:a libvorbis -q:a 4 $D/salvoLaunch_$i.ogg
done
