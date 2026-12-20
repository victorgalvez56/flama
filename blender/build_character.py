# Rebuilds the character from the CC0 Quaternius base body inside the open Blender scene.
# Run from Blender's Python: HERE = "<repo>/blender"; exec(open(HERE + "/build_character.py").read())
import bpy, bmesh, math, os
from mathutils import Vector, kdtree, noise

HERE = globals().get("HERE") or os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "base", "Superhero_Male_FullBody.gltf")  # textures are not needed: every material is replaced

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.import_scene.gltf(filepath=SRC, merge_vertices=True)
for n in ("Icosphere", "Eyes", "Eyebrows"):
    o = bpy.data.objects.get(n)
    if o:
        bpy.data.objects.remove(o, do_unlink=True)
body = bpy.data.objects["SuperHero_Male"]
arm = bpy.data.objects["Armature"]
coll = body.users_collection[0]

# The import splits vertices on UV seams; smoothing would tear the clothes there.
bm = bmesh.new()
bm.from_mesh(body.data)
n0 = len(bm.verts)
bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
print("welded", n0, "->", len(bm.verts))

# The base is a superhero: pull flesh towards the bones so it reads as an ordinary person under the clothes.
SLIM = {"neck_01": 0.84, "clavicle": 0.9, "spine_03": 0.9, "spine_02": 0.95, "upperarm": 0.8, "lowerarm": 0.87, "thigh": (0.97, 0.8), "calf": (0.84, 0.92)}  # a pair runs from the bone head to its tail: legs taper into the knee
layer = bm.verts.layers.deform.active
to_body = body.matrix_world.inverted() @ arm.matrix_world
lines = {}
for bone in arm.data.bones:
    factor = next((f for name, f in SLIM.items() if bone.name.startswith(name)), None)
    if factor and bone.name in body.vertex_groups:
        lines[body.vertex_groups[bone.name].index] = (to_body @ bone.head_local, to_body @ bone.tail_local, factor)
print("slimmed bones", len(lines))
for v in bm.verts:
    move = Vector()
    for g, w in v[layer].items():
        if g in lines:
            a, b, factor = lines[g]
            t = max(0.0, min(1.0, (v.co - a).dot(b - a) / (b - a).length_squared))
            f = factor if isinstance(factor, float) else factor[0] + (factor[1] - factor[0]) * t
            move += (a + (b - a) * t - v.co) * (1 - f) * w
    v.co += move
# Knees: a kneecap bump and a shallow fold under it, so the bare leg is not a smooth tube.
for side in ("l", "r"):
    k = to_body @ arm.data.bones[f"calf_{side}"].head_local
    for v in bm.verts:
        dx = (v.co.x - k.x) / 0.09
        front = max(0.0, min(1.0, (k.y + 0.02 - v.co.y) / 0.06))
        cap = math.exp(-dx * dx - ((v.co.z - k.z - 0.02) / 0.065) ** 2)
        crease_ = math.exp(-dx * dx - ((v.co.z - k.z + 0.04) / 0.018) ** 2)
        v.co.y += front * (-0.007 * cap + 0.0025 * crease_)
# The base skins the knee with a hard switch from thigh to calf, so a bent knee is a square block:
# share the two bones over 14 cm, half way, and the bend becomes a round kneecap.
for side in ("l", "r"):
    kz = (to_body @ arm.data.bones[f"calf_{side}"].head_local).z
    thigh, calf = (body.vertex_groups[f"{b}_{side}"].index for b in ("thigh", "calf"))
    for v in bm.verts:
        both = v[layer].get(thigh, 0.0) + v[layer].get(calf, 0.0)
        if both > 0.5 and abs(v.co.z - kz) < 0.1:
            share = 0.5 * v[layer].get(calf, 0.0) / both + 0.5 * max(0.0, min(1.0, (kz + 0.07 - v.co.z) / 0.14))
            v[layer][thigh], v[layer][calf] = both * (1 - share), both * share
bm.to_mesh(body.data)
bm.free()


def lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def mat(name, hexrgb, rough):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    r, g, bl = ((hexrgb >> 16) & 255) / 255, ((hexrgb >> 8) & 255) / 255, (hexrgb & 255) / 255
    b.inputs["Base Color"].default_value = (lin(r), lin(g), lin(bl), 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = 0
    return m


M = dict(
    skin=mat("Skin", 0xE6B833, 0.52),
    sweater=mat("Sweater", 0x9DBBEF, 0.9),
    shorts=mat("Shorts", 0xF1F1F4, 0.9),
    sock=mat("Sock", 0xF4F4F4, 0.9),
    band=mat("SockBand", 0x8E949C, 0.9),
)


def sstep(a, b, x):
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def smooth(bm, verts, n):
    for _ in range(n):
        bmesh.ops.smooth_vert(bm, verts=verts, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)


CROTCH = (0.84, 0.90)  # height band where both thighs share the shorts: only above the arch between the legs


def garment(name, keep, offset_fn, iters, mats, matidx_fn=None, thick=0.01, extra=None, cuts=(), fold=None, band=None, folds=None, split=False):
    ob = body.copy()
    ob.data = body.data.copy()
    ob.name = ob.data.name = name
    coll.objects.link(ob)
    ob.data.materials.clear()  # before bmesh: clearing slots afterwards resets every face to slot 0
    for m in mats:
        ob.data.materials.append(m)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    for co, no in cuts:  # cut first: clean edge loops for every hem, rib and material change
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep(v.co)], context="VERTS")
    # A cut that lands next to an existing vertex leaves hair-thin faces: weld them, drop anything loose.
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.0015)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-5)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    # The plane cuts leave stray slivers (a few faces each); only the big connected pieces are the garment.
    seen, small = set(), []
    for v0 in bm.verts:
        if v0 in seen:
            continue
        island, stack = [], [v0]
        seen.add(v0)
        while stack:
            v = stack.pop()
            island.append(v)
            for e in v.link_edges:
                o = e.other_vert(v)
                if o not in seen:
                    seen.add(o)
                    stack.append(o)
        if len(island) < 60:
            small += island
    bmesh.ops.delete(bm, geom=small, context="VERTS")
    if fold:  # move weights (e.g. thighs -> pelvis) so a hem stays one ring instead of tearing between bones
        layer = bm.verts.layers.deform.active
        to = ob.vertex_groups[fold[1]].index
        for v in bm.verts:
            for group in fold[0]:
                i = ob.vertex_groups[group].index
                if i in v[layer]:
                    v[layer][to] = v[layer].get(to, 0.0) + v[layer][i]
                    del v[layer][i]
    if split:  # at the crotch seam both thighs must pull equally, or lopsided weights crumple it when the legs spread
        layer = bm.verts.layers.deform.active
        left, right = ob.vertex_groups["thigh_l"].index, ob.vertex_groups["thigh_r"].index
        for v in bm.verts:
            k = sstep(0.07, 0.02, abs(v.co.x)) * sstep(CROTCH[0], CROTCH[1], v.co.z)  # only above the arch: lower down each leg follows its own thigh, or the cloth pinches into a slit
            l, r = v[layer].get(left, 0.0), v[layer].get(right, 0.0)
            if k and l + r:
                v[layer][left], v[layer][right] = l + (r - l) * k / 2, r + (l - r) * k / 2
    rest = {v: v.co.copy() for v in bm.verts}
    if split:  # each leg opening follows its own thigh only, so the seated hem stays a ring instead of shearing with the pelvis
        for v in bm.verts:
            t = sstep(0.75, 0.68, v.co.z) * sstep(0.035, 0.07, abs(v.co.x))
            if t:
                own = left if v.co.x > 0 else right
                for g, w in list(v[layer].items()):
                    v[layer][g] = w * (1 - t)
                v[layer][own] = v[layer].get(own, 0.0) + t
    smooth(bm, bm.verts[:], iters)
    if extra:
        smooth(bm, [v for v in bm.verts if extra[0](rest[v])], extra[1])
    bm.normal_update()
    for v in bm.verts:
        v.co += v.normal * offset_fn(rest[v])
    side = {v: (rest[v].x > 1e-4) - (rest[v].x < -1e-4) for v in bm.verts}

    def apart():  # inflated inner thighs cross the midline and tangle at the crotch once the legs spread: keep each on its side
        for v in bm.verts if split else ():
            sgn = side.get(v)
            if sgn is None:  # added by the subdivision
                sgn = (v.co.x > 1e-4) - (v.co.x < -1e-4)
            if sgn and sgn * v.co.x < 0.002:
                v.co.x = sgn * 0.002

    apart()
    # Normals at an open edge point every which way, which frills the hem: relax the rim after inflating.
    rim = {v for e in bm.edges if e.is_boundary for v in e.verts}
    for _ in range(2):
        rim |= {e.other_vert(v) for v in rim for e in v.link_edges}
    smooth(bm, list(rim), 8)
    for f in bm.faces:
        c = sum((rest[v] for v in f.verts), Vector()) / len(f.verts)
        f.material_index = matidx_fn(c) if matidx_fn else 0
    if band:  # crew neck: the cut through the neck muscles is ragged, so snap the opening to a smooth loop
        neck = [v for v in bm.verts if v.is_boundary and band(v.co)]
        mid = sum((v.co for v in neck), Vector()) / len(neck)
        polar = [(math.atan2(v.co.y - mid.y, v.co.x - mid.x), math.hypot(v.co.x - mid.x, v.co.y - mid.y), v.co.z) for v in neck]

        def loop(a):  # radius and height of the opening at angle a, blurred over its neighbours
            w = [max(0.0, math.cos(a - b)) ** 24 for b, _, _ in polar]
            r = sum(k * q[1] for k, q in zip(w, polar)) / sum(w)
            z = sum(k * q[2] for k, q in zip(w, polar)) / sum(w)
            return Vector((mid.x + r * math.cos(a), mid.y + r * math.sin(a), z))

        for v, (a, _, _) in zip(neck, polar):
            v.co = loop(a)
        smooth(bm, [v for v in rim if band(v.co) and not v.is_boundary], 6)
    if folds:  # real wrinkles need more geometry than the body has: refine, then push the creases in and out
        bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=2, use_grid_fill=True)
        bm.normal_update()
        for v in bm.verts:
            if not v.is_boundary:
                v.co += v.normal * folds(v.co)
        apart()
    # Own shell instead of bmesh.ops.solidify: that one shoots vertices far away at pinched spots (armpit, collar).
    bm.normal_update()
    if not split:  # the shorts get their shell in moves.tailor_shorts, once they are re-cut in the seated pose
        faces, edge = bm.faces[:], [e for e in bm.edges if e.is_boundary]
        inner = {v: bm.verts.new(v.co - v.normal * thick, v) for v in bm.verts[:]}
        for f in faces:
            bm.faces.new([inner[v] for v in reversed(f.verts)], f)
        for e in edge:
            a, b = e.verts
            bm.faces.new((a, b, inner[b], inner[a]), faces[0])
    if band:  # the knitted band itself: a tube along that loop, skinned like the cloth under it
        cloth = bm.verts[:]
        near = kdtree.KDTree(len(cloth))
        for i, v in enumerate(cloth):
            near.insert(v.co, i)
        near.balance()
        layer, SEG, SIDES, R = bm.verts.layers.deform.active, 48, 8, 0.017
        for v in cloth:  # tuck the cut edge and its slivers inside the band
            core = loop(math.atan2(v.co.y - mid.y, v.co.x - mid.x))
            if (v.co - core).length < 2 * R:
                v.co = core
        rings = []
        for i in range(SEG):
            a = 2 * math.pi * i / SEG
            p, out = loop(a), Vector((math.cos(a), math.sin(a), 0))
            src = cloth[near.find(p)[1]]
            ring = []
            for j in range(SIDES):
                b = 2 * math.pi * j / SIDES
                v = bm.verts.new(p + R * (math.cos(b) * out + math.sin(b) * Vector((0, 0, 1))))
                for g, w in src[layer].items():
                    v[layer][g] = w
                ring.append(v)
            rings.append(ring)
        for i in range(SEG):
            for j in range(SIDES):
                bm.faces.new((rings[i][j], rings[(i + 1) % SEG][j], rings[(i + 1) % SEG][(j + 1) % SIDES], rings[i][(j + 1) % SIDES]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    for f in bm.faces:
        f.smooth = True
    bm.to_mesh(ob.data)
    bm.free()
    cn = ob.data.attributes.get("custom_normal")  # imported normals still carry the muscle shading
    if cn:
        ob.data.attributes.remove(cn)
    print(name, len(ob.data.vertices), "verts", len(ob.data.polygons), "faces")
    return ob


# Extra smoothing on the torso and the seat of the shorts irons out the muscles of the base body.
EPS = 1e-4
RIB = 0.006  # collar, cuffs and waistband stand proud of the cloth like a knitted rib


def sweater_offset(c):
    # ramps, not steps: a step folds the cloth over itself and leaves slivers
    rib = RIB * max(sstep(1.0, 0.975, c.z), sstep(0.63, 0.655, abs(c.x)), sstep(1.52, 1.545, c.z) * sstep(0.17, 0.12, abs(c.x)))
    return (0.046 if abs(c.x) < 0.25 else 0.034) + rib


def crease(t):
    return 0.5 - abs(math.sin(t))  # sharp valleys between rounded ridges, like bunched cloth


def wobble(c, k):
    return noise.noise(c * 2.5) * k * 2.2  # bends the creases so they fork and die out instead of running parallel


def patchy(c):
    return max(0.0, 0.45 + 1.1 * noise.noise(c * 7 + Vector((3.1, 1.7, 5.3))))  # creases come in patches, not all the way round


def sweater_folds(c):
    ax = abs(c.x)
    if ax > 0.25:  # sleeve: rings bunch at the elbow and pile up above the cuff
        elbow = math.exp(-(((ax - 0.43) / 0.07) ** 2))
        cuff = sstep(0.5, 0.6, ax) * sstep(0.645, 0.62, ax)
        return crease(ax * math.pi / 0.045 + wobble(c, 2.5)) * (0.007 * elbow + 0.007 * cuff) * patchy(c)
    waist = sstep(1.24, 1.06, c.z) * sstep(1.0, 1.04, c.z)  # the hem sits on the lap and ripples
    pull = sstep(0.1, 0.22, ax) * sstep(1.18, 1.38, c.z) * sstep(1.5, 1.42, c.z)  # drag lines from the armpits
    return crease(c.z * math.pi / 0.055 + wobble(c, 3)) * 0.007 * waist * patchy(c) + crease((c.z + ax * 0.9) * math.pi / 0.05 + wobble(c, 2)) * 0.006 * pull


def shorts_folds(c):  # creases across the lap where the hips bend
    return crease(abs(c.x) * math.pi / 0.04 + wobble(c, 3)) * 0.005 * sstep(0.03, 0.1, abs(c.x)) * sstep(0.74, 0.86, c.z) * sstep(1.04, 0.94, c.z) * patchy(c)


def socks_folds(c):  # the sock slouches at the ankle
    return crease(c.z * math.pi / 0.024 + wobble(c, 2)) * 0.004 * sstep(0.05, 0.09, c.z) * sstep(0.2, 0.14, c.z)


garment("Sweater", lambda c: 0.95 - EPS <= c.z and (c.z <= 1.56 + EPS or abs(c.x) > 0.13) and abs(c.x) <= 0.685 + EPS, sweater_offset, 20, [M["sweater"]], thick=0.012,
        extra=(lambda c: abs(c.x) < 0.2, 8), fold=(("thigh_l", "thigh_r"), "pelvis"), band=lambda c: c.z > 1.5 and abs(c.x) < 0.3, folds=sweater_folds,
        cuts=(((0, 0, 0.985), (0, 0, 1)), ((0.645, 0, 0), (1, 0, 0)), ((-0.645, 0, 0), (1, 0, 0)), ((0, 0, 1.535), (0, 0, 1)),
               ((0, 0, 0.95), (0, 0, 1)), ((0.685, 0, 0), (1, 0, 0)), ((-0.685, 0, 0), (1, 0, 0)), ((0, 0, 1.56), (0, 0, 1))))
def shorts_offset(c):  # 18 mm of ease at the hips (more reads as a cushion), 8 mm off the top of the thigh at the hem and 15 mm underneath, where cloth hangs
    hem = sstep(0.77, 0.64, c.z)
    return 0.018 * (1 - hem) + (0.008 + 0.007 * sstep(-0.02, 0.08, c.y)) * hem


garment("Shorts", lambda c: 0.64 - EPS <= c.z <= 1.10 + EPS and abs(c.x) < 0.35, shorts_offset, 10, [M["shorts"]], thick=0.01,
        extra=(lambda c: abs(c.x) < 0.12 and c.z > 0.8, 30), folds=shorts_folds, split=True, cuts=(((0, 0, 0.665), (0, 0, 1)), ((0, 0, 0.64), (0, 0, 1)), ((0, 0, 1.10), (0, 0, 1))))
garment("Socks", lambda c: c.z <= 0.47 + EPS, lambda c: 0.012 + (0.005 if c.z > 0.40 else 0.0), 5, [M["sock"], M["band"]],
        matidx_fn=lambda c: 1 if c.z > 0.40 else 0, thick=0.008, extra=(lambda c: c.z < 0.13, 10), folds=socks_folds, cuts=(((0, 0, 0.40), (0, 0, 1)), ((0, 0, 0.47), (0, 0, 1))))

# Skin: drop only the head; the flame replaces it.
gi = {g.index: g.name for g in body.vertex_groups}
bm = bmesh.new()
bm.from_mesh(body.data)
dl = bm.verts.layers.deform.active


def dom(v):
    w = v[dl]
    return gi[max(w.keys(), key=lambda k: w[k])] if len(w) else ""


def keep_skin(v):
    # The body stays under the clothes (openings must not show an empty shell); only the head and the
    # feet, which are sealed inside the socks, go.
    return dom(v) != "Head" and v.co.z > 0.12


def covered(c):
    """0 on bare skin, 1 well inside a garment, ramping over the last centimetres before an opening."""
    ax = abs(c.x)
    sweater = sstep(0, 0.06, min(c.z - 0.97, 1.54 - c.z if ax < 0.14 else 1, 0.65 - ax))
    shorts = sstep(0, 0.06, min(c.z - 0.66, 1.08 - c.z)) if ax < 0.35 else 0
    socks = sstep(0, 0.03, 0.465 - c.z)
    return sweater, shorts, socks


bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep_skin(v)], context="VERTS")
bm.normal_update()
for v in bm.verts:  # pull hidden skin inwards so it never pokes through cloth at bent joints
    sweater, shorts, socks = covered(v.co)
    v.co -= v.normal * max(sweater * (0.03 if abs(v.co.x) < 0.25 else 0.022), shorts * 0.06, socks * 0.01)
top = [e for e in bm.edges if e.is_boundary and all(v.co.z > 1.56 for v in e.verts)]
r = bmesh.ops.holes_fill(bm, edges=top, sides=0)  # close the neck stump under the flame
bmesh.ops.triangulate(bm, faces=r["faces"])
print("neck cap faces", len(r["faces"]), "from", len(top), "edges")
for f in bm.faces:
    f.smooth = True
bm.to_mesh(body.data)
bm.free()
body.name = body.data.name = "Skin"
body.data.materials.clear()
body.data.materials.append(M["skin"])
arm.name = "Rig"
print("Skin", len(body.data.vertices), "verts", len(body.data.polygons), "faces")

# Seat: a dark block under the thighs, as in the reference photo.
me = bpy.data.meshes.new("Seat")
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1.0)
bmesh.ops.scale(bm, vec=(0.66, 0.50, 0.435), verts=bm.verts[:])
bmesh.ops.translate(bm, vec=(0, 0.075, 0.2175), verts=bm.verts[:])
bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.03, segments=3, affect="EDGES")
for f in bm.faces:
    f.smooth = True
bm.to_mesh(me)
bm.free()
seat = bpy.data.objects.new("Seat", me)
coll.objects.link(seat)
me.materials.append(mat("Seat", 0x3C3C44, 0.8))  # any darker and it vanishes after tone mapping
