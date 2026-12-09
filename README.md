# WebGL Water: palm pool remix

**Live: https://utku-helvaci.github.io/webgl_water_2/**

A remix of Evan Wallace's [WebGL Water](https://madebyevan.com/webgl-water/)
([source](https://github.com/evanw/webgl-water), MIT). It keeps the ray-traced
pool, the heightfield water and the caustics. It adds:

- **A sticker turned into 3D.** `Untitled.webp` is inflated into a puffy 3D
  figure when the page loads. Three copies bob, hop and splash in the pool
  instead of the original sphere.
- **Palm trees.** Procedural coconut palms on a sand island in the sea. They
  sway in the wind, cast shadows on the sand, the pool floor and the stickers,
  and are reflected in the water.

## Running it locally

The textures are read back from images, so browsers only allow this over
http, not when you open `index.html` straight from disk:

```sh
cd webgl_water_2
python3 -m http.server 8000
# then open http://localhost:8000
```

Any picture with a transparent background works as the sticker. Put it in this
folder and open `http://localhost:8000/?sticker=my-sticker.png`.

## Controls

| Input | Action |
| --- | --- |
| Draw on the water | Make ripples |
| Drag the background / scroll | Orbit the camera / zoom |
| Drag a sticker | Pick it up; let go to drop it, or fling it |
| `1`–`4` | Number of stickers in the pool |
| `B` | Toggle automatic bouncing |
| `R` | Lift the stickers and drop them in again |
| `G` | Toggle gravity |
| `L` | Set the light direction to the camera direction |
| `Space` | Pause |

## How the sticker becomes 3D (`sticker3d.js`)

1. The opaque part of the image (alpha > 0.5) is cropped and resampled onto a
   grid.
2. Inside the outline the Poisson equation `laplacian(u) = -1` is solved, with
   `u = 0` on the outline, using successive over-relaxation. Its solution is
   largest far from the edges and falls smoothly to zero at them.
3. The thickness is `pow(2u, 0.42)`. That gives rounded, balloon-like cross
   sections: arms and the wine glass stay thin, the torso gets thick. The
   sticker's white die-cut border becomes the rounded rim. Teddy and Monster
   Mash use the same trick.
4. From that height field it builds:
   - a two-sided mesh (front, plus a mirrored back) for normal rendering
   - a "shape" texture (thickness, normal, coverage) that the water shader
     ray-marches, so the figure appears in the reflections and refractions
     computed by the original ray tracer
   - CPU tables used for mouse picking and for buoyancy

## Physics (`figures.js`)

Each sticker floats upright like a buoy:

- Buoyancy uses the sticker's actual volume below the local water line. The
  water height and slope under each sticker are read back from the GPU
  simulation every frame, so the stickers ride the ripples and lean with the
  waves.
- The rest is ordinary rigid-body behaviour: water drag, bouncing off the
  floor, walls and each other, and some squash and stretch.
- Between hops a sticker slowly turns to face the camera. Every few seconds
  it jumps with a spin and splashes back down.

## Files

| File | Contents |
| --- | --- |
| `index.html` | Page and help panel |
| `main.js` | Setup, frame loop, mouse and keyboard |
| `renderer.js` | All shaders: pool, water, caustics, figures, sand, sea and sky, palms, shadow map, reflections |
| `water.js` | Water simulation, figure displacement, wave-height probes |
| `sticker3d.js` | Image to inflated 3D figure |
| `figures.js` | Figure physics and picking |
| `palms.js` | Procedural palm geometry and wind animation |
| `island.js` | Sand island terrain |
| `lightgl.js`, `cubemap.js`, `OES_texture_float_linear-polyfill.js` | From the original. lightgl has two small patches, marked "palm-pool remix" |
| `tiles.jpg`, `xneg.jpg`, `xpos.jpg`, `ypos.jpg`, `zneg.jpg`, `zpos.jpg` | Original textures (tile texture by zooboing on Flickr) |

## License

The code is MIT licensed (see `LICENSE`), like the original by Evan Wallace.
The images belong to their respective owners.
