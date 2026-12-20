# Self-check for the exported character: python3 -I blender/check_glb.py public/models/character.glb
import json, struct, sys

b = open(sys.argv[1], "rb").read()
n = struct.unpack("<I", b[12:16])[0]
j = json.loads(b[20:20 + n])
blob = b[20 + n + 8:]
nodes = j["nodes"]


def values(i):
    a = j["accessors"][i]
    bv = j["bufferViews"][a["bufferView"]]
    w = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a["type"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    return [struct.unpack_from("<%df" % w, blob, off + k * 4 * w) for k in range(a["count"])]


anims = {a["name"]: a for a in j["animations"]}
assert set(anims) == {"Think", "Relax", "Wave"}, sorted(anims)
assert any(x.get("name") == "Head" for x in nodes), "no Head joint"
for name, a in anims.items():
    for c in a["channels"]:
        if nodes[c["target"]["node"]].get("name") == "pelvis" and c["target"]["path"] == "translation":
            v = values(a["samplers"][c["sampler"]]["output"])
            # Seated: the pelvis must stay put for the whole clip, 0.42 m below its rest height.
            assert max(abs(p[2] - 0.529) for p in v) < 0.01, (name, v[0], v[-1])
print("ok", sorted(anims), len(b), "bytes")
