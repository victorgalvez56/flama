# Flama

![The character by the campfire, changing pose and turning its flame cold](docs/flama.gif)

A character whose head is a flame, sitting on a log next to a campfire at night. It runs live in the browser: you can move around it, change its pose and turn the flame cold.

Try it: https://flama.victorgalvez.dev

## Why

I have been listening to Gonzalo Genek since 2014. His songs were playing through most of the years I spent learning to build software, and this scene takes its name from his album Flama.

This is a personal project. It does not use his music and he is not involved in it.

## How it was made

No programming knowledge needed for this part.

1. I started from a couple of reference images of the character: yellow skin, a flame for a head, a black visor, a light blue sweater, white shorts and long socks.
2. The body comes from a free base model by Quaternius. I removed the head, made it slimmer and dressed it in Blender, a free 3D program. The clothes were not sculpted by hand. Small scripts generate them, so I can change one number and rebuild the whole character in a few seconds.
3. The character got a seated pose and three moves: thinking, relaxing and a two finger salute.
4. The model was then placed in a scene that the browser draws from scratch many times per second. The fire, the sparks, the smoke, the grass and the moon are not a video and not pictures. They are described with math and computed by the graphics card while you watch.
5. A final pass works like a camera: soft background, a glow around the flames, darker corners and a bit of film grain.

The first version looked nothing like the reference, and the hand went straight through the knee. The shorts took more attempts than anything else. Clothes made for a standing body fold badly once it sits down, so in the end I cut them again directly in the seated pose.

## Run it

```
pnpm install
pnpm dev
```

It needs a browser with WebGPU. To try the fallback, add `?webgl` to the address.

## For developers

three.js 0.187 with `WebGPURenderer` and TSL, TypeScript and Vite. No framework.

The two fires are raymarched volumes. Sparks, smoke, fireflies and mist are instanced particles that move in the shader. The knit of the sweater, the ribs of the socks and the bark are procedural, so the model ships without a single image file. The fire sound is generated from noise in the browser and stays off until you press Sound.

The Blender scripts are in `blender/`. `build_character.py` makes the body and the clothes, `moves.py` makes the poses and exports `public/models/character.glb`.

If the frame rate drops under 40, the scene renders fewer pixels until it recovers. With reduced motion turned on in the system, the camera intro, the idle orbit and the flicker are skipped.

## License

MIT for the code. The base body is a CC0 model by Quaternius.
