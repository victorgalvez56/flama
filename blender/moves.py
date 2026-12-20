# Seated moves, keyed as one action per move and pushed to NLA tracks for the glTF export.
import bpy, bmesh, math, os
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

HERE = globals().get("HERE") or os.path.dirname(os.path.abspath(__file__))
exec(compile(open(os.path.join(HERE, "pose.py")).read(), "pose.py", "exec"))


PALM = 0.024  # first guess for the wrist height over the knee skin; hand_on_knee raises it until the palm clears
CLEAR = 0.017  # knuckle bones stay this far off the leg: half the palm plus the mesh around the joint
SKIN = 0.011  # a finger bone this close to the leg is touching it; the thumb is half as thick again


def rest_hand(side):
    """Splay of a relaxed hand; the curl comes from the leg itself in hand_on_knee. Call in the T pose, like curl."""
    s = 1 if side == "l" else -1
    for finger, spread in zip(FINGERS, (-7, -2, 3, 8)):
        rot(f"{finger}_01_{side}", (0, 0, 1), s * spread)


def leg_gap(side):
    """Signed distance from a world point to that leg's posed skin, negative inside."""
    skin = bpy.data.objects["Skin"]
    ev = skin.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    legs = {skin.vertex_groups[f"{b}_{side}"].index for b in ("thigh", "calf")}
    own = [sum(g.weight for g in v.groups if g.group in legs) > 0.5 for v in me.vertices]
    tree = BVHTree.FromPolygons([skin.matrix_world @ v.co for v in me.vertices],
                                [tuple(f.vertices) for f in me.polygons if all(own[i] for i in f.vertices)])
    ev.to_mesh_clear()

    def gap(p):
        loc, no, _, _ = tree.find_nearest(p)
        return (Vector(p) - loc).dot(no)
    return gap


def hand_on_knee(side):
    """Lay the hand on the real knee: a ray finds the skin, the palm lifts until it clears, each finger curls until it touches."""
    s = 1 if side == "l" else -1
    upper, lower, hand = f"upperarm_{side}", f"lowerarm_{side}", f"hand_{side}"
    knee, shoulder = P[f"calf_{side}"].head.copy(), P[upper].head.copy()
    reach = P[upper].length + P[lower].length
    uphill = P[f"thigh_{side}"].head - knee
    uphill.z = 0
    uphill.normalize()
    skin = bpy.data.objects["Skin"]
    inv = skin.matrix_world.inverted()
    for back in (0.035, 0.06, 0.085, 0.11, 0.135):  # a short arm rests further up the thigh instead of overstretching
        hit, q, no, _ = skin.ray_cast(inv @ (knee + uphill * back + Vector((0, 0, 0.3))), (inv.to_3x3() @ Vector((0, 0, -1))).normalized(),
                                      distance=0.55, depsgraph=bpy.context.evaluated_depsgraph_get())
        if not hit:
            raise RuntimeError(f"no leg surface under the {side} hand")
        q = skin.matrix_world @ q
        n = (inv.transposed().to_3x3() @ no).normalized()
        if (q + n * PALM + uphill * 0.065 - shoulder).length < reach * 0.95:
            break
    else:
        raise RuntimeError(f"the {side} arm cannot reach the leg, lean the torso further (LEAN in pose.py)")
    gap = leg_gap(side)
    pole = shoulder + Vector((s * 0.4, 0.3, -0.2))
    knuckles = [f"{f}_01_{side}" for f in FINGERS + ("thumb",)]
    def place(n, lift):
        fwd = -uphill
        for _ in range(2):  # second pass: a wrist bent more than 30 degrees off the forearm looks broken
            fwd = (fwd - n * fwd.dot(n)).normalized()
            wrist = q + n * lift - fwd * 0.065
            assert (wrist - shoulder).length < reach * 0.99, f"{side} wrist out of reach"
            ik(upper, lower, wrist, pole)
            forearm = (P[lower].tail - P[lower].head).normalized()
            bend = forearm.angle(fwd)
            if bend <= math.radians(30):
                break
            fwd = forearm.lerp(fwd, math.radians(30) / bend)
        orient(hand, fwd, -n)

    def tilt(deg):  # how unevenly the two edges of the palm sit over the leg with this roll
        place(Matrix.Rotation(math.radians(deg), 3, -uphill) @ n, PALM)
        return abs(gap(P[f"index_01_{side}"].head) - gap(P[f"pinky_01_{side}"].head))

    n = Matrix.Rotation(math.radians(min(range(-30, 31, 5), key=tilt)), 3, -uphill) @ n
    lift = PALM
    for _ in range(5):
        place(n, lift)
        low = min([gap(P[hand].head) - CLEAR, gap(P[knuckles[-1]].head) - 0.012] + [gap(P[b].head) for b in knuckles])  # wrist and thumb pad are thicker
        if low >= CLEAR:
            break
        lift += CLEAR - low
    posed = P[hand].matrix.to_3x3() @ P[hand].bone.matrix_local.to_3x3().inverted()
    # flex axes of the T pose, carried along with the hand; the thumb drops by rolling about the arm's length
    joints = [(f"{f}_0{i}", (f"{f}_0{i}",), (0, 1, 0), cap, 30 if i == 1 else 8, SKIN)
              for f in FINGERS for i, cap in enumerate((22, 28, 18), 1)]
    # about X a mirrored hand turns the same way, so the side cancels out for the thumb
    thumb = ("thumb_01", ("thumb_01", "thumb_02", "thumb_03"), (s, 0, 0), 30, 44, SKIN * 1.5)
    for bone, probes, axis, cap, back, touch in joints + [thumb]:
        axis = posed @ Vector(axis)
        rot(f"{bone}_{side}", axis, s * -back)  # start lifted, so a finger that would sink into the leg stays out
        for _ in range((cap + back) // 4):
            if min(gap(P[f"{b}_{side}"].tail) for b in probes) < touch:
                break
            rot(f"{bone}_{side}", axis, s * 4)


def think():
    """The reference photo: left fist under the chin, right hand on the knee."""
    reset()
    curl("l", 75, 95, 70, thumb=1.0)
    rest_hand("r")
    sit()
    hand_on_knee("r")
    head, sh = P["Head"].head.copy(), P["upperarm_l"].head.copy()
    ik("upperarm_l", "lowerarm_l", head + Vector((0.08, -0.18, -0.12)), sh + Vector((0.12, -0.25, -0.5)))
    orient("hand_l", (-0.2, 0.05, 1), (0, 1, 0))
    rot("Head", (0, 1, 0), 6)
    rot("neck_01", (0, 1, 0), 3)


def relax():
    reset()
    rest_hand("l")
    rest_hand("r")
    sit()
    hand_on_knee("r")
    hand_on_knee("l")


def wave(t):
    """A two-finger salute off the edge of the visor: t = 0 at the brow, t = 1 flicked out. Small and unhurried."""
    reset()
    for finger, bend in (("index", (4, 6, 4)), ("middle", (6, 8, 6)), ("ring", (80, 95, 70)), ("pinky", (88, 100, 75))):
        for i, a in enumerate(bend, 1):
            rot(f"{finger}_0{i}_l", (0, 1, 0), a)
    curl("l", 0, 0, 0, thumb=1.5)  # thumb folded over the two curled fingers
    rest_hand("r")
    sit()
    hand_on_knee("r")
    head, sh = P["Head"].head.copy(), P["upperarm_l"].head.copy()
    ik("upperarm_l", "lowerarm_l", head + Vector((0.19 + 0.05 * t, -0.12 - 0.14 * t, 0.02 - 0.02 * t)), sh + Vector((0.5, 0.0, -0.4)))
    orient("hand_l", (-0.4 + 0.65 * t, -0.1 - 0.9 * t, 1 - 0.25 * t), (0.3, -1, -0.2 - 0.8 * t))
    rot("Head", (0, 1, 0), 3 + 3 * t)  # the head tips with the flick
    rot("Head", (1, 0, 0), -4 * t)


SEAM = globals().get("SEAM") or (0.6, 1.0)  # how far down the shorts leg the cloth between the thighs runs, and how fast it drops to the seat


def tailor_shorts():
    """The shorts come off the T-pose body as two tubes, and seated with the legs apart they never read as one
    garment. The hips and thighs hold the same pose in every move, so the cloth is re-cut once in that pose:
    hips and legs fused into one surface, with a plain closed seam where the legs meet at the body."""
    think()
    upd()
    ob = bpy.data.objects["Shorts"]
    names = [g.name for g in ob.vertex_groups]
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    bm = bmesh.new()
    bm.from_mesh(ev.to_mesh())
    ev.to_mesh_clear()
    bm.transform(ob.matrix_world)
    # the three openings: waist and both hems, each with the plane it is cut on again after the remesh
    rim, seen, holes = [e for e in bm.edges if e.is_boundary], set(), []
    for e0 in rim:
        if e0.verts[0] in seen:
            continue
        loop, stack = [], [e0.verts[0]]
        seen.add(e0.verts[0])
        while stack:
            v = stack.pop()
            loop.append(v.co)
            for e in v.link_edges:
                o = e.other_vert(v)
                if e.is_boundary and o not in seen:
                    seen.add(o)
                    stack.append(o)
        c = sum(loop, Vector()) / len(loop)
        holes.append((c, max((q - c).length for q in loop), Vector(np.linalg.svd(np.array([q - c for q in loop]))[2][2])))
    assert len(holes) == 3, len(holes)
    holes.sort(key=lambda h: -h[0].z)
    axis = {s: (P[f"thigh_{s}"].head.copy(), (P[f"thigh_{s}"].tail - P[f"thigh_{s}"].head).normalized()) for s in "lr"}
    cuts, reach = [(holes[0][0], holes[0][1], holes[0][2] * (1 if holes[0][2].z > 0 else -1))], {}
    for c, r, _ in holes[1:]:
        s = "l" if c.x > 0 else "r"
        reach[s] = (c - axis[s][0]).dot(axis[s][1])
        cuts.append((c, r, axis[s][1]))
    bmesh.ops.holes_fill(bm, edges=rim, sides=0)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    # a short ramp of cloth from the belly to the seat closes the seam where the legs meet (bare, it reads as a hole); past it each leg is its own tube
    N, ring = 10, []
    for i in range(N + 1):
        t = i / N
        a, b = (axis[s][0] + axis[s][1] * (-0.06 + t * (SEAM[0] * reach[s] + 0.06)) for s in "rl")
        low = min(a.z, b.z) - 0.075
        top = low + (0.5 * (a.z + b.z) + 0.05 - low) * (1 - t) ** SEAM[1] + 0.012
        ring.append([bm.verts.new((q.x, q.y, z)) for q, z in ((a, low), (b, low), (b, top), (a, top))])
    for r0, r1 in zip(ring, ring[1:]):
        for j in range(4):
            bm.faces.new((r0[j], r0[(j + 1) % 4], r1[(j + 1) % 4], r1[j]))
    bm.faces.new(ring[0])
    bm.faces.new(ring[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new("tailor")
    bm.to_mesh(me)
    bm.free()
    tmp = bpy.data.objects.new("tailor", me)
    bpy.context.scene.collection.objects.link(tmp)
    mod = tmp.modifiers.new("remesh", "REMESH")
    mod.mode, mod.voxel_size = "VOXEL", 0.005
    dg = bpy.context.evaluated_depsgraph_get()
    ev = tmp.evaluated_get(dg)
    bm = bmesh.new()
    bm.from_mesh(ev.to_mesh())
    ev.to_mesh_clear()
    bpy.data.objects.remove(tmp)
    bpy.data.meshes.remove(me)

    def lap(co):  # between the two thigh axes: where the wedge meets the legs and the join must melt away
        return all((co - axis[s][0]).cross(axis[s][1]).z * (1 if s == "l" else -1) > 0 and (co - axis[s][0]).dot(axis[s][1]) < SEAM[0] * reach[s] + 0.03 for s in "lr")

    # long relaxing pulls that patch taut like cloth held by both thighs, and irons out the folds of the base body
    for sel, n in ((bm.verts[:], 6), ([v for v in bm.verts if lap(v.co)], 300)):
        for _ in range(n):
            bmesh.ops.smooth_vert(bm, verts=sel, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.normal_update()
    for v in bm.verts:
        v.co += v.normal * 0.003  # smoothing shrinks: give the ease back so no skin pokes through
    for c, r, n in cuts:  # only the cloth round that opening: the plane of the waist also runs through the thighs

        def near(v):
            d = (v.co - c).dot(n)
            return -0.04 < d < 0.04 and (v.co - c - n * d).length < r * 1.25

        faces = [f for f in bm.faces if all(near(v) for v in f.verts)]
        geom = faces + list({e for f in faces for e in f.edges}) + list({v for f in faces for v in f.verts})
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=c - n * 0.008, plane_no=n, clear_outer=True)
    bm.normal_update()
    faces, edge = bm.faces[:], [e for e in bm.edges if e.is_boundary]
    inner = {v: bm.verts.new(v.co - v.normal * 0.004) for v in bm.verts[:]}
    for f in faces:
        bm.faces.new([inner[v] for v in reversed(f.verts)])
    for e in edge:
        a, b = e.verts
        bm.faces.new((a, b, inner[b], inner[a]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    # shortcut: bound rigidly to the pelvis, exact while every move keeps this seat; blend thigh weights back in when a move shifts a leg
    layer, hips = bm.verts.layers.deform.verify(), names.index("pelvis")
    back = (rig.matrix_world @ P["pelvis"].matrix @ P["pelvis"].bone.matrix_local.inverted()).inverted()
    for v in bm.verts:
        v[layer][hips] = 1.0
        v.co = ob.matrix_world.inverted() @ (back @ v.co)
    for f in bm.faces:
        f.smooth = True
    new = bpy.data.meshes.new("Shorts")
    bm.to_mesh(new)
    bm.free()
    for m in ob.data.materials:
        new.materials.append(m)
    stale, ob.data = ob.data, new
    for n in names:  # group names live on the mesh: same order, so the indices written above still hold
        ob.vertex_groups.new(name=n)
    bpy.data.meshes.remove(stale)
    print("tailored shorts", len(new.vertices), "verts")


def snapshot():
    return {pb.name: (pb.rotation_quaternion.copy(), pb.location.copy()) for pb in P}


def build_actions():
    """Pose first with no action assigned (an active action would override reset()), then key."""
    if rig.animation_data:
        rig.animation_data_clear()
    for a in list(bpy.data.actions):
        bpy.data.actions.remove(a)
    moves = {}
    tailor_shorts()
    think()
    moves["Think"] = [(0, snapshot()), (30, snapshot())]
    relax()
    moves["Relax"] = [(0, snapshot()), (30, snapshot())]
    moves["Wave"] = []
    for f, t in ((0, 0), (9, 1), (16, 1), (34, 0), (48, 0)):  # quick out, a beat held, slow back, a rest before it repeats
        wave(t)
        moves["Wave"].append((f, snapshot()))
    ad = rig.animation_data_create()
    for name, keys in moves.items():
        act = bpy.data.actions.new(name)
        ad.action = act
        if ad.action_slot is None:
            ad.action_slot = act.slots[0] if len(act.slots) else act.slots.new(id_type="OBJECT", name="Rig")
        last = {}
        for frame, snap in keys:
            for pb in P:
                q, loc = snap[pb.name]
                if pb.name in last and last[pb.name].dot(q) < 0:
                    q = -q  # keep keys on the same hemisphere so sampling does not swing the long way
                last[pb.name] = q
                pb.rotation_quaternion = q
                pb.keyframe_insert("rotation_quaternion", frame=frame)
            P["pelvis"].location = snap["pelvis"][1]
            P["pelvis"].keyframe_insert("location", frame=frame)
        ad.action = None
        tr = ad.nla_tracks.new()
        tr.name = name
        tr.strips.new(name, 0, act)
        tr.mute = name != "Think"
    bpy.context.scene.frame_set(0)
    upd()
    print("actions", [(a.name, tuple(a.frame_range)) for a in bpy.data.actions])


def export(path):
    bpy.context.scene.render.fps = 30
    bpy.context.scene.frame_set(0)
    return bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_apply=True, export_yup=True,
        export_skins=True, export_influence_nb=4, export_all_influences=False, export_morph=False,
        export_animations=True, export_animation_mode="NLA_TRACKS",
        export_force_sampling=True, export_frame_step=1,
        export_optimize_animation_size=True, export_optimize_animation_keep_anim_armature=True,
        export_anim_slide_to_zero=True, export_rest_position_armature=True,
        export_draco_mesh_compression_enable=False,
    )
