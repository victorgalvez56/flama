# Pose helpers for the seated character. Everything is expressed in world space
# (the rig sits at the origin: Z up, the character faces -Y, its left is +X).
import bpy, math
from mathutils import Vector, Matrix

rig = bpy.data.objects["Rig"]
P = rig.pose.bones
FINGERS = ("index", "middle", "ring", "pinky")


def upd():
    bpy.context.view_layer.update()


def reset():
    for pb in P:
        pb.rotation_mode = "QUATERNION"
        pb.location = (0, 0, 0)
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.scale = (1, 1, 1)
    upd()


def _about_head(pb, R):
    m = pb.matrix.copy()
    h = m.to_translation()
    pb.matrix = Matrix.Translation(h) @ R.to_4x4() @ Matrix.Translation(-h) @ m
    upd()


def rot(name, axis, deg):
    _about_head(P[name], Matrix.Rotation(math.radians(deg), 3, Vector(axis).normalized()))


def move(name, delta):
    pb = P[name]
    pb.matrix = Matrix.Translation(Vector(delta)) @ pb.matrix
    upd()


def aim(name, direction):
    pb = P[name]
    cur = (pb.tail - pb.head).normalized()
    _about_head(pb, cur.rotation_difference(Vector(direction).normalized()).to_matrix())


def ik(upper, lower, target, pole):
    a, b = P[upper], P[lower]
    S, T = a.head.copy(), Vector(target)
    l1, l2 = a.length, b.length
    n = T - S
    d = min(n.length, (l1 + l2) * 0.999)
    n.normalize()
    k = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
    h = math.sqrt(max(l1 * l1 - k * k, 0))
    p = Vector(pole) - S
    p = (p - n * p.dot(n)).normalized()
    aim(upper, n * k + p * h)
    aim(lower, S + n * d - b.head)


def orient(name, fwd, palm, rest_palm=(0, 0, -1)):
    """Point the bone along fwd with its palm side facing palm (both world)."""
    pb = P[name]
    rest = pb.bone.matrix_local.to_3x3()

    def basis(f, p):
        f = Vector(f).normalized()
        p = Vector(p)
        p = (p - f * p.dot(f)).normalized()
        return Matrix((f, p, f.cross(p))).transposed()

    f0 = (pb.bone.tail_local - pb.bone.head_local).normalized()
    R = basis(fwd, palm) @ basis(f0, rest_palm).transposed()
    head = pb.matrix.to_translation()
    pb.matrix = Matrix.Translation(head) @ (R @ rest).to_4x4()
    upd()


def yaw_foot(side, deg):
    pb = P["foot_" + side]
    R = Matrix.Rotation(math.radians(deg), 3, "Z") @ pb.bone.matrix_local.to_3x3()
    pb.matrix = Matrix.Translation(pb.matrix.to_translation()) @ R.to_4x4()
    upd()


def curl(side, a1, a2, a3, thumb=0.0):
    """Curl the fingers. Call while the arm is still in the T pose: the flex axis is world Y."""
    s = 1 if side == "l" else -1
    for f, k in zip(FINGERS, (0.85, 1.0, 1.1, 1.22)):  # real hands never curl every finger the same
        for i, a in enumerate((a1, a2, a3), 1):
            rot(f"{f}_0{i}_{side}", (0, 1, 0), s * a * k)
    if thumb:
        rot(f"thumb_01_{side}", (1, 0, 0), s * 55 * thumb)
        rot(f"thumb_01_{side}", (0, 0, 1), s * 25 * thumb)
        rot(f"thumb_02_{side}", (0, 0, 1), s * 35 * thumb)
        rot(f"thumb_03_{side}", (0, 0, 1), s * 45 * thumb)


LEAN = 14  # extra forward lean of the torso, degrees: upright, the arms are too short to lay a hand on the knee


def sit(spread=(42, 34), forward=(0.05, -0.03), yaw=4, drop=0.42):
    """Seated base with the weight slightly to one side: legs apart unevenly, one foot ahead, hips turned."""
    move("pelvis", (0, 0.03, -drop))
    rot("pelvis", (1, 0, 0), -8)
    rot("pelvis", (0, 0, 1), yaw)
    rot("pelvis", (0, 1, 0), -2)
    for b, a in (("spine_01", 7), ("spine_02", 6), ("spine_03", 5)):
        rot(b, (1, 0, 0), a + LEAN / 3)
    rot("neck_01", (1, 0, 0), -LEAN * 0.6)  # the head stays level instead of staring at the ground
    rot("spine_02", (0, 0, 1), -yaw * 0.7)
    rot("spine_02", (0, 1, 0), 3)
    for side, s, deg, fwd in (("l", 1, spread[0], forward[0]), ("r", -1, spread[1], forward[1])):
        hip = P["thigh_" + side].head
        r = math.radians(deg)
        knee = hip + Vector((s * math.sin(r), -math.cos(r), 0.02)) * P["thigh_" + side].length
        ankle = Vector((knee.x + s * 0.03, knee.y - 0.04 - fwd, 0.088))
        ik("thigh_" + side, "calf_" + side, ankle, knee + Vector((0, 0, 0.3)))
        yaw_foot(side, s * (deg - 8))
