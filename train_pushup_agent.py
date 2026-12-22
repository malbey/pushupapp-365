import json
import os
import numpy as np


def make_pushup_frame_3d(
    phase, rom=1.0, flare=0.6, hip_sag=0.0, knee_mode=False,
    asym=0.0, shoulder_w=0.40, torso_len=0.52,
    upper_arm=0.30, forearm=0.28, thigh=0.42, shin=0.42,
    hand_width_mult=1.35,
):
    eff = phase * rom
    hw = (shoulder_w * hand_width_mult) / 2.0
    l_wri, r_wri = np.array([-hw, 0.0, 0.0]), np.array([hw, 0.0, 0.0])

    leg_len = thigh if knee_mode else (thigh + shin)
    total_len = torso_len + leg_len
    max_y = (upper_arm + forearm) * 0.96 * 0.95
    min_y = 0.14
    mid_y = np.clip(max_y - eff * (max_y - min_y), 0.10, max_y)

    pivot_z = -np.sqrt(max(0.05, total_len**2 - max_y**2))
    sho_z = pivot_z + np.sqrt(max(0.05, total_len**2 - mid_y**2))
    z_shift = 0.04 * (1.0 - 2.0 * eff)
    pivot_z_adj = pivot_z - (sho_z - z_shift)

    l_y = np.clip(max_y - eff * (1.0 + asym) * (max_y - min_y), 0.10, max_y)
    r_y = np.clip(max_y - eff * (1.0 - asym) * (max_y - min_y), 0.10, max_y)
    l_sho = np.array([-shoulder_w / 2.0, l_y, z_shift])
    r_sho = np.array([shoulder_w / 2.0, r_y, z_shift])
    mid_sho = 0.5 * (l_sho + r_sho)

    pivot = np.array([0.0, 0.05 if knee_mode else 0.04, pivot_z_adj])
    spine_dir = mid_sho - pivot
    spine_u = spine_dir / (np.linalg.norm(spine_dir) + 1e-8)

    hip_c = pivot + (leg_len / total_len) * spine_dir + np.array([0.0, hip_sag * 0.25, 0.0])
    hip_w = shoulder_w * 0.72
    l_hip, r_hip = hip_c + [-hip_w / 2.0, 0.0, 0.0], hip_c + [hip_w / 2.0, 0.0, 0.0]

    if knee_mode:
        l_kne, r_kne = pivot + [-hip_w / 2.0, 0.0, 0.0], pivot + [hip_w / 2.0, 0.0, 0.0]
        l_ank = l_kne + [0.0, shin * 0.35, -shin * 0.9]
        r_ank = r_kne + [0.0, shin * 0.35, -shin * 0.9]
    else:
        kc = pivot + (shin / total_len) * spine_dir + np.array([0.0, hip_sag * 0.12, 0.0])
        l_kne, r_kne = kc + [-hip_w / 2.0, 0.0, 0.0], kc + [hip_w / 2.0, 0.0, 0.0]
        l_ank, r_ank = pivot + [-hip_w / 2.5, 0.0, 0.0], pivot + [hip_w / 2.5, 0.0, 0.0]

    def solve_elbow(sho, wri, sgn):
        v = wri - sho
        d = np.clip(np.linalg.norm(v), abs(upper_arm - forearm) + 1e-4, upper_arm + forearm - 1e-4)
        u = v / np.linalg.norm(v)
        a = (upper_arm**2 - forearm**2 + d**2) / (2.0 * d)
        h = np.sqrt(max(0.0, upper_arm**2 - a**2))
        pole = np.array([sgn * flare, 0.15, -(1.0 - flare)])
        pole -= np.dot(pole, u) * u
        pole /= np.linalg.norm(pole) + 1e-8
        return sho + a * u + h * pole

    head_c = mid_sho + spine_u * 0.16 + np.array([0.0, 0.04, 0.0])
    return np.stack([
        head_c + [0.0, -0.02, 0.07],
        head_c + [-0.035, 0.01, 0.055],
        head_c + [0.035, 0.01, 0.055],
        head_c + [-0.075, 0.01, -0.01],
        head_c + [0.075, 0.01, -0.01],
        l_sho, r_sho,
        solve_elbow(l_sho, l_wri, -1.0), solve_elbow(r_sho, r_wri, 1.0),
        l_wri, r_wri, l_hip, r_hip, l_kne, r_kne, l_ank, r_ank,
    ], axis=0)


def project_camera(pts3d, az_deg, el_deg, dist=2.8, roll_deg=0.0, fov_deg=60.0):
    az, el, rl = np.radians(az_deg), np.radians(el_deg), np.radians(roll_deg)
    target = np.array([0.0, 0.25, -0.35])
    cam = target + dist * np.array([np.cos(el) * np.sin(az), np.sin(el), np.cos(el) * np.cos(az)])
    fwd = target - cam
    fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, [0.0, 1.0, 0.0])
    right = np.array([1.0, 0.0, 0.0]) if np.linalg.norm(right) < 1e-6 else right / np.linalg.norm(right)
    up = np.cross(right, fwd)
    c, s = np.cos(rl), np.sin(rl)
    rr, ur = c * right + s * up, -s * right + c * up
    rel = pts3d - cam
    z_c = np.clip(rel @ fwd, 0.1, None)
    f = 0.5 / np.tan(np.radians(fov_deg) / 2.0)
    return np.stack([0.5 + (rel @ rr) / z_c * f, 0.5 - (rel @ ur) / z_c * f], axis=-1), z_c


def frame_feat(kp, cf):
    def wmid(i, j):
        c1 = cf[i] if cf[i] > 0.15 else 0.0
        c2 = cf[j] if cf[j] > 0.15 else 0.0
        return 0.5 * (kp[i] + kp[j]) if c1 + c2 == 0 else (c1 * kp[i] + c2 * kp[j]) / (c1 + c2)

    ms, mh, mw, me = wmid(5, 6), wmid(11, 12), wmid(9, 10), wmid(7, 8)
    scale = max(np.linalg.norm(kp[5] - kp[6]), np.linalg.norm(ms - mh), 0.05)
    d_wri, d_elb = (mw - ms) / scale, (me - ms) / scale
    d_hip, d_nos = (mh - ms) / scale, (kp[0] - ms) / scale

    def cos_ang(a, b, c):
        v1, v2 = a - b, c - b
        n = np.linalg.norm(v1) * np.linalg.norm(v2)
        return 1.0 if n < 1e-6 else float(np.clip(np.dot(v1, v2) / n, -1.0, 1.0))

    return np.array([
        d_wri[0], d_wri[1], d_elb[0], d_elb[1], d_hip[0], d_hip[1], d_nos[0], d_nos[1],
        np.linalg.norm(mw - ms) / scale,
        np.linalg.norm(me - ms) / scale,
        np.linalg.norm(kp[9] - kp[5]) / scale,
        np.linalg.norm(kp[10] - kp[6]) / scale,
        np.linalg.norm(kp[5] - kp[6]) / scale,
        np.linalg.norm(kp[9] - kp[10]) / scale,
        np.linalg.norm(kp[7] - kp[8]) / scale,
        cos_ang(kp[5], kp[7], kp[9]),
        cos_ang(kp[6], kp[8], kp[10]),
    ], dtype=np.float32)


def make_samples(n_clips=450, frames_per_clip=90, seed=1):
    rng = np.random.default_rng(seed)
    X_list, y_list, w_list = [], [], []
    for _ in range(n_clips):
        az = rng.uniform(0, 360)
        el = rng.uniform(40, 82) if rng.random() < 0.35 else rng.uniform(0, 82)
        dist_cam = rng.uniform(1.8, 4.2)
        roll = rng.uniform(-12, 12)
        fov = rng.uniform(45, 75)
        body = dict(
            shoulder_w=rng.uniform(0.34, 0.48), torso_len=rng.uniform(0.45, 0.62),
            upper_arm=rng.uniform(0.26, 0.35), forearm=rng.uniform(0.24, 0.33),
            hand_width_mult=rng.uniform(0.85, 1.85),
        )
        form = dict(
            rom=rng.uniform(0.50, 1.05), flare=rng.uniform(0.05, 1.0),
            hip_sag=rng.uniform(-0.55, 0.45), knee_mode=bool(rng.random() < 0.25),
            asym=rng.uniform(-0.20, 0.20),
        )
        is_static = rng.random() < 0.22
        jitter = rng.uniform(0.004, 0.015)

        if is_static:
            base = rng.uniform(0.0, 1.0)
            phases = np.clip(base + rng.normal(0, 0.015, frames_per_clip), 0.0, 1.0)
        else:
            period = rng.uniform(22, 95)
            start = rng.uniform(0, 2 * np.pi)
            phases = 0.5 - 0.5 * np.cos(start + np.arange(frames_per_clip) * (2 * np.pi / period))

        feats = np.zeros((frames_per_clip, 17), dtype=np.float32)
        skp = None
        for i, ph in enumerate(phases):
            kp, zc = project_camera(make_pushup_frame_3d(ph, **form, **body), az, el, dist_cam, roll, fov)
            kp += rng.normal(0, jitter, kp.shape)
            zn = (zc - zc.min()) / (zc.max() - zc.min() + 1e-6)
            cf = np.clip(0.95 - 0.55 * zn + rng.normal(0, 0.06, 17), 0.10, 0.99)
            if rng.random() < 0.10:
                j = int(rng.integers(5, 13))
                cf[j] = rng.uniform(0.02, 0.15)
                kp[j] += rng.normal(0, 0.08, 2)
            if skp is None:
                skp = kp.copy()
            else:
                mask = cf >= 0.25
                a = 0.35 * np.minimum(cf[mask] / 0.8, 1.0)[:, None]
                skp[mask] = a * kp[mask] + (1.0 - a) * skp[mask]
            feats[i] = frame_feat(skp, cf)

        ema = feats[0].copy()
        for i in range(frames_per_clip):
            ema = 0.94 * ema + 0.06 * feats[i]
            if i >= 15 and i % 3 == 0:
                X_list.append(np.concatenate([feats[i], feats[i] - ema]))
                y_list.append(phases[i])
                w_list.append(0.4 if is_static else 1.0)

    return np.array(X_list, np.float32), np.array(y_list, np.float32), np.array(w_list, np.float32)


def main():
    X, y, w = make_samples(n_clips=450, frames_per_clip=90, seed=1)
    mu, sd = X.mean(axis=0), X.std(axis=0) + 1e-6
    Xn = (X - mu) / sd

    rng = np.random.default_rng(0)
    def init_l(i, o):
        return rng.normal(0, np.sqrt(2.0 / i), (i, o)).astype(np.float32), np.zeros(o, np.float32)

    W1, b1 = init_l(34, 64)
    W2, b2 = init_l(64, 32)
    W3, b3 = init_l(32, 1)
    params = [W1, b1, W2, b2, W3, b3]
    m_a = [np.zeros_like(p) for p in params]
    v_a = [np.zeros_like(p) for p in params]
    sig = lambda z: 1.0 / (1.0 + np.exp(-np.clip(z, -20, 20)))

    step = 0
    for _ in range(28):
        perm = rng.permutation(len(Xn))
        for st in range(0, len(Xn), 256):
            idx = perm[st:st + 256]
            xb, yb, wb = Xn[idx], y[idx, None], w[idx, None]
            z1 = xb @ W1 + b1
            h1 = np.maximum(0.0, z1)
            z2 = h1 @ W2 + b2
            h2 = np.maximum(0.0, z2)
            p = sig(h2 @ W3 + b3)

            dz3 = (2.0 / len(idx)) * wb * (p - yb) * p * (1.0 - p)
            gW3, gb3 = h2.T @ dz3, dz3.sum(axis=0)
            dz2 = (dz3 @ W3.T) * (z2 > 0)
            gW2, gb2 = h1.T @ dz2, dz2.sum(axis=0)
            dz1 = (dz2 @ W2.T) * (z1 > 0)
            gW1, gb1 = xb.T @ dz1, dz1.sum(axis=0)

            step += 1
            for pa, gr, ma, va in zip(params, [gW1, gb1, gW2, gb2, gW3, gb3], m_a, v_a):
                ma[:] = 0.9 * ma + 0.1 * gr
                va[:] = 0.999 * va + 0.001 * (gr * gr)
                pa -= 3e-3 * (ma / (1.0 - 0.9**step)) / (np.sqrt(va / (1.0 - 0.999**step)) + 1e-8)

    os.makedirs("models", exist_ok=True)
    payload = {
        "mu": np.round(mu, 5).tolist(),
        "sd": np.round(sd, 5).tolist(),
        "W1": np.round(W1, 5).tolist(), "b1": np.round(b1, 5).tolist(),
        "W2": np.round(W2, 5).tolist(), "b2": np.round(b2, 5).tolist(),
        "W3": np.round(W3, 5).tolist(), "b3": np.round(b3, 5).tolist(),
    }
    with open("models/pushup_agent.json", "w") as f:
        json.dump(payload, f)
    print(f"Saved models/pushup_agent.json ({os.path.getsize('models/pushup_agent.json') / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
