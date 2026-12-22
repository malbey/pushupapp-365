import json
import math
import os
import time
import numpy as np

# Training scale (increase if you want even more synthetic reps in GitHub Actions)
N_POS = 2200   # pushup sequences (~2–4 reps each across angles & styles)
N_NEG = 1800   # hard-negative sequences (waving, curls, clapping, shaking, etc.)
EPOCHS = 26
BATCH_SIZE = 1024
LR = 3.0e-3
SEED = 42

NOSE, LS, RS, LE, RE, LW, RW, LH, RH = range(9)
FEAT_DIM = 68
WIN_SEC = 1.8
VEL_DT = 0.14


def ik_2bone(shoulder, wrist, L1, L2, elbow_hint):
    d_vec = wrist - shoulder
    d = float(np.linalg.norm(d_vec))
    d_clamped = max(abs(L1 - L2) + 1e-3, min(L1 + L2 - 1e-3, d))
    axis = d_vec / max(d, 1e-8)
    a = (L1 * L1 - L2 * L2 + d_clamped * d_clamped) / (2.0 * d_clamped)
    h = math.sqrt(max(0.0, L1 * L1 - a * a))
    perp = elbow_hint - float(np.dot(elbow_hint, axis)) * axis
    pn = float(np.linalg.norm(perp))
    if pn < 1e-5:
        perp = np.cross(axis, np.array([0.0, 0.0, 1.0]))
        pn = float(np.linalg.norm(perp))
        if pn < 1e-5:
            perp = np.array([0.0, 1.0, 0.0])
            pn = 1.0
    return shoulder + a * axis + h * (perp / pn)


def project_3d(pts3, cam_pos, target, roll_rad, fov_deg, aspect):
    fwd = target - cam_pos
    fwd = fwd / max(float(np.linalg.norm(fwd)), 1e-8)
    world_up = np.array([0.0, 1.0, 0.0]) if abs(float(fwd[1])) <= 0.98 else np.array([0.0, 0.0, 1.0])
    right = np.cross(fwd, world_up)
    right = right / max(float(np.linalg.norm(right)), 1e-8)
    up = np.cross(right, fwd)
    cr, sr = math.cos(roll_rad), math.sin(roll_rad)
    right_r = cr * right + sr * up
    up_r = -sr * right + cr * up

    rel = pts3 - cam_pos[None, None, :]
    z = np.maximum(np.einsum('tjk,k->tj', rel, fwd), 0.25)
    x = np.einsum('tjk,k->tj', rel, right_r)
    y = np.einsum('tjk,k->tj', rel, up_r)
    f = 1.0 / math.tan(math.radians(fov_deg) * 0.5)
    img_x = 0.5 + 0.5 * ((x * f) / (z * aspect))
    img_y = 0.5 - 0.5 * ((y * f) / z)
    return np.stack([img_x, img_y], axis=-1).astype(np.float32)


def angle_2d(ax, ay, bx, by, cx, cy):
    bax, bay = ax - bx, ay - by
    bcx, bcy = cx - bx, cy - by
    mba = math.hypot(bax, bay)
    mbc = math.hypot(bcx, bcy)
    if mba < 1e-6 or mbc < 1e-6:
        return 180.0
    cv = (bax * bcx + bay * bcy) / (mba * mbc)
    if cv < -1.0:
        cv = -1.0
    elif cv > 1.0:
        cv = 1.0
    return math.degrees(math.acos(cv))


def extract_seq_features(xy, scores, ts):
    """Exact mirror of PushupAgent.extractFeatures in pushup-agent.js (68 dims)."""
    T = xy.shape[0]
    feats = np.zeros((T, FEAT_DIM), dtype=np.float32)
    xy_l = xy.tolist()
    sc_l = np.clip(scores, 0.0, 1.0).tolist()
    ts_l = ts.tolist()

    ht, hms, hnose, hle, hre, hlw, hrw, hmh = [], [], [], [], [], [], [], []
    hgap, hwspr, hsc = [], [], []

    for i in range(T):
        p = xy_l[i]
        s = sc_l[i]
        t = ts_l[i]

        has_ls = s[LS] >= 0.20
        has_rs = s[RS] >= 0.20
        if has_ls and has_rs:
            msx = 0.5 * (p[LS][0] + p[RS][0])
            msy = 0.5 * (p[LS][1] + p[RS][1])
        elif has_ls:
            msx, msy = p[LS][0], p[LS][1]
        elif has_rs:
            msx, msy = p[RS][0], p[RS][1]
        else:
            msx, msy = 0.5, 0.5

        has_lw = s[LW] >= 0.20
        has_rw = s[RW] >= 0.20
        if has_lw and has_rw:
            mwx = 0.5 * (p[LW][0] + p[RW][0])
            mwy = 0.5 * (p[LW][1] + p[RW][1])
        elif has_lw:
            mwx, mwy = p[LW][0], p[LW][1]
        elif has_rw:
            mwx, mwy = p[RW][0], p[RW][1]
        else:
            mwx, mwy = msx, msy + 0.15

        has_lh = s[LH] >= 0.22
        has_rh = s[RH] >= 0.22
        has_hip = has_lh or has_rh
        if has_lh and has_rh:
            mhx = 0.5 * (p[LH][0] + p[RH][0])
            mhy = 0.5 * (p[LH][1] + p[RH][1])
        elif has_lh:
            mhx, mhy = p[LH][0], p[LH][1]
        elif has_rh:
            mhx, mhy = p[RH][0], p[RH][1]
        else:
            mhx, mhy = msx, msy

        has_n = s[NOSE] >= 0.20
        nx = p[NOSE][0] if has_n else msx
        ny = p[NOSE][1] if has_n else msy

        sw = math.hypot(p[LS][0] - p[RS][0], p[LS][1] - p[RS][1]) if (has_ls and has_rs) else 0.0
        arm_sum = 0.0
        arm_cnt = 0
        if has_ls and s[LE] >= 0.20 and has_lw:
            arm_sum += (math.hypot(p[LS][0] - p[LE][0], p[LS][1] - p[LE][1]) +
                        math.hypot(p[LE][0] - p[LW][0], p[LE][1] - p[LW][1]))
            arm_cnt += 1
        if has_rs and s[RE] >= 0.20 and has_rw:
            arm_sum += (math.hypot(p[RS][0] - p[RE][0], p[RS][1] - p[RE][1]) +
                        math.hypot(p[RE][0] - p[RW][0], p[RE][1] - p[RW][1]))
            arm_cnt += 1
        avg_arm = arm_sum / arm_cnt if arm_cnt else 0.0
        torso_len = math.hypot(mhx - msx, mhy - msy) if has_hip else 0.0
        raw_scale = max(sw * 1.15, avg_arm * 0.65, torso_len * 0.72, 0.06)

        ht.append(t)
        hms.append((msx, msy))
        hnose.append((nx, ny))
        hle.append((p[LE][0], p[LE][1]) if s[LE] >= 0.20 else (msx, msy))
        hre.append((p[RE][0], p[RE][1]) if s[RE] >= 0.20 else (msx, msy))
        hlw.append((p[LW][0], p[LW][1]) if has_lw else (mwx, mwy))
        hrw.append((p[RW][0], p[RW][1]) if has_rw else (mwx, mwy))
        hmh.append((mhx, mhy))
        gap_raw = mwy - msy
        hgap.append(gap_raw)
        hwspr.append(abs(p[LW][0] - p[RW][0]) if (has_lw and has_rw) else 0.0)
        hsc.append(raw_scale)

        while len(ht) > 1 and (t - ht[0]) > WIN_SEC:
            ht.pop(0); hms.pop(0); hnose.pop(0); hle.pop(0); hre.pop(0)
            hlw.pop(0); hrw.pop(0); hmh.pop(0); hgap.pop(0); hwspr.pop(0); hsc.pop(0)

        scale = max(max(hsc) * 0.85, raw_scale, 0.06)
        v_idx = len(ht) - 1
        for k in range(len(ht) - 2, -1, -1):
            v_idx = k
            if (t - ht[k]) >= VEL_DT:
                break
        dt_v = max(1e-3, t - ht[v_idx])
        use_vel = (t - ht[v_idx]) >= 0.02

        row = feats[i]
        # [0..8] Visibility / confidence scores
        for j in range(9):
            row[j] = s[j]

        # [9..26] Shoulder-midpoint-relative coordinates
        c = 9
        for j in range(9):
            mc = 0.22 if j >= 7 else 0.20
            if s[j] >= mc:
                dx = (p[j][0] - msx) / scale
                dy = (p[j][1] - msy) / scale
                row[c] = -3.5 if dx < -3.5 else (3.5 if dx > 3.5 else dx)
                row[c + 1] = -3.5 if dy < -3.5 else (3.5 if dy > 3.5 else dy)
            c += 2

        # [27..40] World-frame velocities [nose, mid_s, le, re, lw, rw, mid_h]
        if use_vel:
            inv_ds = 1.0 / (dt_v * scale)
            for cp, pp in (
                (hnose[-1], hnose[v_idx]), (hms[-1], hms[v_idx]),
                (hle[-1], hle[v_idx]), (hre[-1], hre[v_idx]),
                (hlw[-1], hlw[v_idx]), (hrw[-1], hrw[v_idx]),
                (hmh[-1], hmh[v_idx]),
            ):
                vx = (cp[0] - pp[0]) * inv_ds
                vy = (cp[1] - pp[1]) * inv_ds
                row[c] = -6.0 if vx < -6.0 else (6.0 if vx > 6.0 else vx)
                row[c + 1] = -6.0 if vy < -6.0 else (6.0 if vy > 6.0 else vy)
                c += 2
        else:
            c += 14

        # [41..54] Geometric scalars
        vl = has_ls and s[LE] >= 0.20 and has_lw
        vr = has_rs and s[RE] >= 0.20 and has_rw
        al = angle_2d(p[LS][0], p[LS][1], p[LE][0], p[LE][1], p[LW][0], p[LW][1]) if vl else 180.0
        ar = angle_2d(p[RS][0], p[RS][1], p[RE][0], p[RE][1], p[RW][0], p[RW][1]) if vr else 180.0
        if vl and vr:
            ab = 0.5 * (al + ar)
            am = min(al, ar)
        elif vl:
            ab = am = al
        elif vr:
            ab = am = ar
        else:
            ab = am = 180.0

        gap_l = ((p[LW][1] - p[LS][1]) / scale) if (has_ls and has_lw) else (gap_raw / scale)
        gap_r = ((p[RW][1] - p[RS][1]) / scale) if (has_rs and has_rw) else (gap_raw / scale)
        gap_avg = gap_raw / scale
        w_abv_e_l = ((p[LE][1] - p[LW][1]) / scale) if (s[LE] >= 0.20 and has_lw) else 0.0
        w_abv_e_r = ((p[RE][1] - p[RW][1]) / scale) if (s[RE] >= 0.20 and has_rw) else 0.0

        if has_hip:
            tdy = (mhy - msy) / scale
            tdx = abs(mhx - msx) / scale
            t_horiz = tdx / max(1e-5, math.hypot(tdx, tdy))
        else:
            tdy = 0.0
            tdx = 0.0
            t_horiz = 0.5

        nose_abv = ((msy - ny) / scale) if has_n else 0.0
        uf_s = 0.0
        uf_c = 0
        if vl:
            u = math.hypot(p[LS][0] - p[LE][0], p[LS][1] - p[LE][1])
            f = math.hypot(p[LE][0] - p[LW][0], p[LE][1] - p[LW][1])
            if f > 1e-4:
                uf_s += min(3.0, u / f)
                uf_c += 1
        if vr:
            u = math.hypot(p[RS][0] - p[RE][0], p[RS][1] - p[RE][1])
            f = math.hypot(p[RE][0] - p[RW][0], p[RE][1] - p[RW][1])
            if f > 1e-4:
                uf_s += min(3.0, u / f)
                uf_c += 1

        row[c] = al / 180.0
        row[c + 1] = ar / 180.0
        row[c + 2] = ab / 180.0
        row[c + 3] = am / 180.0
        row[c + 4] = max(-2.5, min(2.5, gap_l))
        row[c + 5] = max(-2.5, min(2.5, gap_r))
        row[c + 6] = max(-2.5, min(2.5, gap_avg))
        row[c + 7] = max(-2.0, min(2.0, w_abv_e_l))
        row[c + 8] = max(-2.0, min(2.0, w_abv_e_r))
        row[c + 9] = max(-2.0, min(3.0, tdy))
        row[c + 10] = max(0.0, min(3.0, tdx))
        row[c + 11] = t_horiz
        row[c + 12] = max(-1.5, min(2.0, nose_abv))
        row[c + 13] = uf_s / uf_c if uf_c else 1.0
        c += 14

        # [55..67] Rolling-window motion & wrist-stability features
        min_sy = max_sy = hms[0][1]
        min_ny = max_ny = hnose[0][1]
        min_lwx = max_lwx = hlw[0][0]
        min_lwy = max_lwy = hlw[0][1]
        min_rwx = max_rwx = hrw[0][0]
        min_rwy = max_rwy = hrw[0][1]
        min_g = max_g = hgap[0]
        min_ws = max_ws = hwspr[0]
        lw_path = rw_path = 0.0

        for k in range(1, len(ht)):
            sy = hms[k][1]
            ny_k = hnose[k][1]
            if sy < min_sy: min_sy = sy
            if sy > max_sy: max_sy = sy
            if ny_k < min_ny: min_ny = ny_k
            if ny_k > max_ny: max_ny = ny_k
            lx, ly = hlw[k]
            rx, ry = hrw[k]
            if lx < min_lwx: min_lwx = lx
            if lx > max_lwx: max_lwx = lx
            if ly < min_lwy: min_lwy = ly
            if ly > max_lwy: max_lwy = ly
            if rx < min_rwx: min_rwx = rx
            if rx > max_rwx: max_rwx = rx
            if ry < min_rwy: min_rwy = ry
            if ry > max_rwy: max_rwy = ry
            lw_path += math.hypot(lx - hlw[k - 1][0], ly - hlw[k - 1][1])
            rw_path += math.hypot(rx - hrw[k - 1][0], ry - hrw[k - 1][1])
            gk = hgap[k]
            if gk < min_g: min_g = gk
            if gk > max_g: max_g = gk
            wk = hwspr[k]
            if wk < min_ws: min_ws = wk
            if wk > max_ws: max_ws = wk

        ms_y_drop = (msy - min_sy) / scale
        ms_y_range = (max_sy - min_sy) / scale
        nose_y_drop = (ny - min_ny) / scale
        nose_y_range = (max_ny - min_ny) / scale
        win_dur = max(0.10, t - ht[0])
        lw_spd = min(6.0, (lw_path / win_dur) / scale) if len(ht) >= 2 else 0.0
        rw_spd = min(6.0, (rw_path / win_dur) / scale) if len(ht) >= 2 else 0.0
        lw_rng = math.hypot(max_lwx - min_lwx, max_lwy - min_lwy) / scale
        rw_rng = math.hypot(max_rwx - min_rwx, max_rwy - min_rwy) / scale
        wrist_rng_max = min(4.0, max(lw_rng, rw_rng))
        wrist_rng_avg = min(4.0, 0.5 * (lw_rng + rw_rng))
        w_spread_rng = min(3.0, (max_ws - min_ws) / scale)
        min_gap_win = max(-2.5, min(2.5, min_g / scale))
        max_gap_win = max(0.15, max_g / scale)
        gap_comp = max(-1.5, min(2.5, (max_g - gap_raw) / scale))
        gap_ratio = max(-1.0, min(1.8, (gap_raw / scale) / max_gap_win))
        sh_vs_w = ms_y_range / (ms_y_range + wrist_rng_avg + 0.05)
        head_sh_sync = max(-2.0, min(2.0, nose_y_drop - ms_y_drop))

        row[c] = max(-0.5, min(2.5, ms_y_drop))
        row[c + 1] = min(3.0, ms_y_range)
        row[c + 2] = max(-0.5, min(2.5, nose_y_drop))
        row[c + 3] = min(3.0, nose_y_range)
        row[c + 4] = lw_spd
        row[c + 5] = rw_spd
        row[c + 6] = wrist_rng_max
        row[c + 7] = w_spread_rng
        row[c + 8] = min_gap_win
        row[c + 9] = sh_vs_w
        row[c + 10] = head_sh_sync
        row[c + 11] = gap_comp
        row[c + 12] = gap_ratio

    return feats


def random_camera(rng, mode_bias=None, close_up=False):
    if mode_bias == 'front':
        az = rng.uniform(-0.6, 0.6)
    elif mode_bias == 'side':
        az = rng.choice([-1.0, 1.0]) * (math.pi * 0.5 + rng.uniform(-0.35, 0.35))
    elif mode_bias == '34':
        az = rng.choice([-1.0, 1.0]) * rng.uniform(0.4, 1.2)
    else:
        az = rng.uniform(-math.pi, math.pi)
    elev = math.radians(rng.uniform(3.0, 58.0))
    dist = rng.uniform(0.95, 1.6) if close_up else rng.uniform(1.35, 3.6)
    fov = rng.uniform(44.0, 74.0)
    roll = math.radians(rng.uniform(-11.0, 11.0))
    r = rng.random()
    if r < 0.60:
        aspect = rng.uniform(0.55, 0.80)
    elif r < 0.90:
        aspect = rng.uniform(1.20, 1.78)
    else:
        aspect = rng.uniform(0.85, 1.15)
    target = np.array([rng.uniform(-0.14, 0.14), rng.uniform(0.18, 0.52), rng.uniform(-0.15, 0.25)])
    cx = dist * math.cos(elev) * math.sin(az)
    cy = max(0.06, dist * math.sin(elev) + 0.10)
    cz = dist * math.cos(elev) * math.cos(az) + target[2]
    return np.array([cx, cy, cz]), target, roll, fov, aspect


def add_movenet_noise(rng, xy, is_pushup=True, force_hide_hips=False):
    T = xy.shape[0]
    noisy = xy + rng.normal(0.0, rng.uniform(0.002, 0.017), size=xy.shape).astype(np.float32)
    scores = rng.uniform(0.55, 0.97, size=(T, 9)).astype(np.float32)
    for j in range(9):
        if rng.random() < 0.20:
            scores[:, j] *= rng.uniform(0.55, 0.95)
    if force_hide_hips or rng.random() < (0.48 if is_pushup else 0.60):
        scores[:, LH] = rng.uniform(0.02, 0.18, size=T)
        scores[:, RH] = rng.uniform(0.02, 0.18, size=T)
    elif rng.random() < 0.20:
        scores[:, int(rng.choice([LH, RH]))] = rng.uniform(0.05, 0.19, size=T)
    if rng.random() < 0.16:
        far = ((LS, LE, LW), (RS, RE, RW))[int(rng.integers(2))]
        if rng.random() < 0.65:
            scores[:, far[2]] = rng.uniform(0.05, 0.22, size=T)
        if rng.random() < 0.45:
            scores[:, far[1]] = rng.uniform(0.05, 0.22, size=T)
    if rng.random() < 0.25:
        dm = rng.random((T, 9)) < 0.04
        scores[dm] = rng.uniform(0.05, 0.18, size=int(dm.sum()))
    oof = (noisy[:, :, 0] < -0.05) | (noisy[:, :, 0] > 1.05) | (noisy[:, :, 1] < -0.05) | (noisy[:, :, 1] > 1.05)
    scores[oof] = np.minimum(scores[oof], 0.10)
    return noisy, scores


PUSHUP_STYLES = [
    'regular', 'regular', 'regular', 'knee', 'incline', 'decline',
    'wide', 'diamond', 'partial', 'fast', 'slow', 'asymm'
]


def gen_pushup_seq(rng, style=None, mode_bias=None, force_hide_hips=False):
    fps = rng.uniform(12.0, 26.0)
    dur = rng.uniform(2.8, 5.4)
    T = int(dur * fps)
    ts = np.cumsum(np.maximum(0.02, (1.0 / fps) * rng.uniform(0.80, 1.25, size=T)))

    sh_half = rng.uniform(0.17, 0.24)
    L1 = rng.uniform(0.26, 0.34)
    L2 = rng.uniform(0.24, 0.31)
    torso_len = rng.uniform(0.42, 0.56)
    head_fwd = rng.uniform(0.18, 0.26)
    head_up = rng.uniform(0.04, 0.11)

    if style is None:
        style = str(rng.choice(PUSHUP_STYLES))

    wrist_y = rng.uniform(0.18, 0.45) if style == 'incline' else 0.0
    foot_y = rng.uniform(0.15, 0.40) if style == 'decline' else 0.0
    if style == 'wide':
        w_half = sh_half * rng.uniform(1.45, 1.85)
    elif style == 'diamond':
        w_half = sh_half * rng.uniform(0.15, 0.45)
    else:
        w_half = sh_half * rng.uniform(0.85, 1.35)

    wrist_z_off = rng.uniform(-0.10, 0.08)
    pivot_z = -torso_len - (rng.uniform(0.32, 0.46) if style == 'knee' else rng.uniform(0.68, 0.88))
    sh_top_above = (L1 + L2) * rng.uniform(0.84, 0.96)
    depth = rng.uniform(0.40, 0.62) if style == 'partial' else rng.uniform(0.58, 0.88)
    sh_bot_above = max(0.08, min(sh_top_above - 0.14, sh_top_above * (1.0 - depth)))

    if style == 'fast':
        rep_period = rng.uniform(0.95, 1.50)
    elif style == 'slow':
        rep_period = rng.uniform(2.60, 4.20)
    else:
        rep_period = rng.uniform(1.30, 2.90)

    start_off = rng.uniform(0.0, rep_period)
    pause_top = rng.uniform(0.0, 0.45)
    pause_bot = rng.uniform(0.0, 0.35)
    hip_sag = rng.uniform(-0.08, 0.08)
    sway = rng.uniform(0.0, 0.03)
    w_drift = rng.uniform(0.0, 0.025)
    flare = rng.uniform(0.25, 0.95)
    yaw_d = rng.uniform(-0.05, 0.05)

    lw_base = np.array([w_half, wrist_y, wrist_z_off])
    rw_base = np.array([-w_half, wrist_y, wrist_z_off])
    l_hint = np.array([flare, 0.15, -(1.0 - flare * 0.6)])
    r_hint = np.array([-flare, 0.15, -(1.0 - flare * 0.6)])
    pts3 = np.zeros((T, 9, 3), dtype=np.float32)
    phases = np.zeros(T, dtype=np.float32)

    down_end = 0.45
    bot_end = min(0.65, down_end + pause_bot * 0.25)
    up_end = min(0.95, 1.0 - pause_top * 0.22)
    frac_hip = torso_len / max(0.3, -pivot_z)

    for i in range(T):
        t = ts[i] + start_off
        u = (t % rep_period) / rep_period
        if u < down_end:
            p = 0.5 - 0.5 * math.cos(math.pi * (u / down_end))
        elif u < bot_end:
            p = 1.0
        elif u < up_end:
            p = 0.5 + 0.5 * math.cos(math.pi * ((u - bot_end) / max(0.08, up_end - bot_end)))
        else:
            p = 0.0

        asymm = rng.uniform(-0.05, 0.05) if style == 'asymm' else 0.0
        sh_y = wrist_y + sh_top_above - p * (sh_top_above - sh_bot_above)
        sh_z = sway * math.sin(2.0 * math.pi * u) + 0.03 * p
        sh_x = sway * 0.7 * math.sin(math.pi * u) + yaw_d * p
        lw = lw_base + np.array([w_drift * math.sin(t * 0.8), 0.0, w_drift * math.cos(t * 0.7)])
        rw = rw_base + np.array([-w_drift * math.sin(t * 0.8), 0.0, -w_drift * math.cos(t * 0.7)])
        ls = np.array([sh_half + sh_x, sh_y + asymm * p, sh_z])
        rs = np.array([-sh_half + sh_x, sh_y - asymm * p, sh_z])
        le = ik_2bone(ls, lw, L1, L2, l_hint)
        re = ik_2bone(rs, rw, L1, L2, r_hint)
        hip_y = sh_y + frac_hip * (foot_y - sh_y) + hip_sag * (1.0 - 0.3 * p)
        hip_z = sh_z - torso_len * math.sqrt(max(0.2, 1.0 - ((sh_y - foot_y) / max(0.4, -pivot_z)) ** 2))
        pts3[i] = [
            [sh_x, sh_y + head_up * (1.0 - 0.4 * p), sh_z + head_fwd],
            ls, rs, le, re, lw, rw,
            [sh_half * 0.82 + sh_x, hip_y, hip_z],
            [-sh_half * 0.82 + sh_x, hip_y, hip_z],
        ]
        phases[i] = p

    cam_pos, target, roll, fov, aspect = random_camera(rng, mode_bias=mode_bias)
    mid_y = wrist_y + 0.5 * (sh_top_above + sh_bot_above) * 0.85
    target = np.array([rng.uniform(-0.15, 0.15), mid_y + rng.uniform(-0.12, 0.12), rng.uniform(-0.22, 0.18)])
    cam_pos[1] = max(0.05, mid_y + (cam_pos[1] - 0.35))
    xy = project_3d(pts3, cam_pos, target, roll, fov, aspect)
    if rng.random() < 0.5:
        xy[:, :, 0] = 1.0 - xy[:, :, 0]
        for a, b in ((LS, RS), (LE, RE), (LW, RW), (LH, RH)):
            xy[:, [a, b]] = xy[:, [b, a]]
    xy_n, sc = add_movenet_noise(rng, xy, True, force_hide_hips)
    return xy_n, sc, ts, phases, np.ones(T, dtype=np.float32)


# Double-weight hardest false-positive traps (waving, curls, bow/nod, plank wave)
NEGATIVE_KINDS = [
    'wave_1_high', 'wave_1_mid', 'wave_1_mid', 'wave_2_high',
    'wave_low', 'wave_low', 'wave_alt', 'wave_close_front', 'wave_close_front',
    'standing_wave_side', 'desk_sit_wave', 'desk_sit_wave',
    'face_touch_wave', 'adjust_phone_reach',
    'bicep_curl', 'bicep_curl', 'tricep_push', 'tricep_push',
    'clap', 'overhead_press', 'talking_gestures', 'jumping_jacks',
    'squat', 'bow_nod', 'bow_nod', 'floor_reach',
    'plank_wave', 'plank_wave', 'plank_hold',
    'cam_shake_stand', 'cam_shake_plank', 'random_noise',
]


def gen_negative_seq(rng, kind=None, mode_bias=None, force_hide_hips=False):
    fps = rng.uniform(12.0, 26.0)
    dur = rng.uniform(2.8, 5.4)
    T = int(dur * fps)
    ts = np.cumsum(np.maximum(0.02, (1.0 / fps) * rng.uniform(0.80, 1.25, size=T)))

    if kind is None:
        kind = str(rng.choice(NEGATIVE_KINDS))

    sh_half = rng.uniform(0.17, 0.24)
    L1 = rng.uniform(0.26, 0.34)
    L2 = rng.uniform(0.24, 0.31)
    torso_len = rng.uniform(0.42, 0.56)
    head_up = rng.uniform(0.18, 0.26)
    freq = rng.uniform(0.45, 2.7)
    phi0 = rng.uniform(0.0, 2.0 * math.pi)
    pts3 = np.zeros((T, 9, 3), dtype=np.float32)
    is_pu = np.zeros(T, dtype=np.float32)
    phases = np.zeros(T, dtype=np.float32)
    is_plank = kind in ('plank_wave', 'plank_hold', 'cam_shake_plank')

    if kind == 'random_noise':
        xy = rng.uniform(0.05, 0.95, size=(T, 9, 2)).astype(np.float32)
        sc = rng.uniform(0.20, 0.95, size=(T, 9)).astype(np.float32)
        return xy, sc, ts, phases, is_pu

    if is_plank:
        sh_top = (L1 + L2) * rng.uniform(0.82, 0.96)
        w_half = sh_half * rng.uniform(0.90, 1.35)
        lw_base = np.array([w_half, 0.0, 0.0])
        rw_base = np.array([-w_half, 0.0, 0.0])
        side = 'L' if rng.random() < 0.5 else 'R'
        w_amp_y = rng.uniform(0.28, 0.62)
        lh_hint = np.array([0.7, 0.1, -0.7])
        rh_hint = np.array([-0.7, 0.1, -0.7])
        for i in range(T):
            t = ts[i]
            sx = 0.03 * math.sin(2.0 * math.pi * 0.4 * t + phi0)
            sy = 0.025 * math.sin(2.0 * math.pi * 0.5 * t + phi0)
            ls = np.array([sh_half + sx, sh_top + sy, 0.0])
            rs = np.array([-sh_half + sx, sh_top + sy, 0.0])
            lw = lw_base.copy()
            rw = rw_base.copy()
            if kind == 'plank_wave':
                wm = np.array([
                    0.22 * math.sin(2.0 * math.pi * freq * t + phi0),
                    w_amp_y + 0.16 * math.sin(2.0 * math.pi * freq * t),
                    0.22,
                ])
                if side == 'L':
                    lw = ls + np.array([0.22, -0.05, 0.18]) + wm * np.array([1.0, 1.0, 0.4])
                else:
                    rw = rs + np.array([-0.22, -0.05, 0.18]) + wm * np.array([-1.0, 1.0, 0.4])
            le = ik_2bone(ls, lw, L1, L2, lh_hint)
            re = ik_2bone(rs, rw, L1, L2, rh_hint)
            hy = sh_top * 0.60 + sy * 0.7
            pts3[i] = [
                [sx, sh_top + 0.07 + sy, 0.22],
                ls, rs, le, re, lw, rw,
                [sh_half * 0.85 + sx, hy, -torso_len],
                [-sh_half * 0.85 + sx, hy, -torso_len],
            ]
        if kind == 'plank_hold':
            is_pu[:] = 1.0
    else:
        hip_y_base = 0.70 if kind in ('desk_sit_wave', 'floor_reach', 'adjust_phone_reach') else 0.95
        sh_y_base = hip_y_base + torso_len
        lh_hint = np.array([0.8, -0.4, -0.2])
        rh_hint = np.array([-0.8, -0.4, -0.2])
        for i in range(T):
            t = ts[i]
            s1 = math.sin(2.0 * math.pi * freq * t + phi0)
            s2 = math.sin(2.0 * math.pi * freq * t + phi0 + math.pi)
            bob = 0.015 * math.sin(math.pi * t + phi0)
            hip_y = hip_y_base + bob
            sh_y = sh_y_base + bob
            lz = 0.0
            sx = 0.02 * math.sin(1.2 * t + phi0)

            if kind == 'squat':
                q = 0.5 - 0.5 * math.cos(math.pi * freq * t + phi0)
                hip_y -= 0.40 * q
                sh_y -= 0.42 * q
                lz = 0.22 * q
                lw = np.array([sh_half * 1.1, sh_y - 0.12, 0.35 + 0.10 * q])
                rw = np.array([-sh_half * 1.1, sh_y - 0.12, 0.35 + 0.10 * q])
            elif kind == 'bow_nod':
                q = 0.5 - 0.5 * math.cos(math.pi * freq * t + phi0)
                sh_y -= 0.26 * q
                lz = 0.34 * q
                lw = np.array([sh_half * 1.05, hip_y + 0.10 + 0.04 * s1, 0.05])
                rw = np.array([-sh_half * 1.05, hip_y + 0.10 - 0.04 * s1, 0.05])
            elif kind == 'floor_reach':
                q = 0.5 - 0.5 * math.cos(0.9 * math.pi * freq * t + phi0)
                sh_y -= 0.30 * q
                lz = 0.32 * q
                lw = np.array([sh_half * 0.9, sh_y - 0.28 + 0.12 * s1, 0.35 + 0.16 * q])
                rw = np.array([-sh_half * 0.9, sh_y - 0.28 - 0.12 * s1, 0.35 + 0.16 * q])
            elif kind == 'adjust_phone_reach':
                q = 0.5 - 0.5 * math.cos(0.8 * math.pi * freq * t + phi0)
                sh_y -= 0.18 * q
                lz = 0.25 * q
                lw = np.array([sh_half * 0.3 + 0.12 * s1, sh_y - 0.10 + 0.14 * q, 0.45 + 0.10 * q])
                rw = np.array([-sh_half * 0.9, hip_y + 0.05, 0.10])
            elif kind == 'face_touch_wave':
                q = 0.5 - 0.5 * math.cos(1.1 * math.pi * freq * t + phi0)
                lw = np.array([sh_half * (0.2 + 0.5 * (1.0 - q)), sh_y - 0.18 + 0.38 * q, 0.20 + 0.06 * s1])
                rw = np.array([-sh_half * (0.3 + 0.5 * q), sh_y - 0.24 + 0.28 * (1.0 - q), 0.18])
            elif kind == 'wave_1_high':
                lw = np.array([sh_half + 0.25 + 0.20 * s1, sh_y + 0.28 + 0.10 * math.cos(2 * math.pi * freq * t), 0.15])
                rw = np.array([-sh_half * 1.15, hip_y + 0.05, 0.05])
            elif kind in ('wave_1_mid', 'wave_close_front'):
                lw = np.array([sh_half + 0.12 + 0.25 * s1, sh_y - 0.06 + 0.20 * s2, 0.28])
                rw = (np.array([-sh_half * (0.9 + 0.25 * s1), sh_y - 0.12 + 0.18 * s1, 0.25])
                      if kind == 'wave_close_front' else np.array([-sh_half * 1.1, hip_y + 0.02, 0.10]))
            elif kind == 'standing_wave_side':
                lw = np.array([sh_half + 0.18 + 0.22 * s1, sh_y - 0.14 + 0.26 * s1, 0.20 + 0.18 * s2])
                rw = np.array([-sh_half - 0.18 - 0.22 * s2, sh_y - 0.14 + 0.26 * s2, 0.20 + 0.18 * s1])
            elif kind == 'desk_sit_wave':
                lw = np.array([sh_half * (0.6 + 0.5 * s1), sh_y - 0.32 + 0.22 * math.sin(1.4 * freq * t), 0.28 + 0.12 * s2])
                rw = np.array([-sh_half * (0.6 + 0.5 * s2), sh_y - 0.32 + 0.22 * math.cos(1.2 * freq * t), 0.28 + 0.12 * s1])
            elif kind == 'wave_2_high':
                lw = np.array([sh_half + 0.22 + 0.20 * s1, sh_y + 0.22 + 0.16 * abs(s1), 0.18])
                rw = np.array([-sh_half - 0.22 - 0.20 * s1, sh_y + 0.22 + 0.16 * abs(s1), 0.18])
            elif kind == 'wave_low':
                lw = np.array([sh_half * (0.9 + 0.4 * s1), sh_y - 0.30 + 0.18 * s1, 0.25 + 0.12 * s2])
                rw = np.array([-sh_half * (0.9 + 0.4 * s2), sh_y - 0.30 + 0.18 * s2, 0.25 + 0.12 * s1])
            elif kind == 'wave_alt':
                lw = np.array([sh_half + 0.16 + 0.18 * s1, sh_y + 0.02 + 0.26 * s1, 0.24])
                rw = np.array([-sh_half - 0.16 - 0.18 * s2, sh_y + 0.02 + 0.26 * s2, 0.24])
            elif kind == 'bicep_curl':
                q = 0.5 - 0.5 * math.cos(1.2 * math.pi * freq * t + phi0)
                lw = np.array([sh_half * 1.05, sh_y - 0.48 + 0.38 * q, 0.15 + 0.18 * q])
                rw = np.array([-sh_half * 1.05, sh_y - 0.48 + 0.38 * q, 0.15 + 0.18 * q])
            elif kind == 'tricep_push':
                q = 0.5 - 0.5 * math.cos(1.3 * math.pi * freq * t + phi0)
                lw = np.array([sh_half * 0.95, sh_y - 0.22 - 0.06 * q, 0.18 + 0.38 * q])
                rw = np.array([-sh_half * 0.95, sh_y - 0.22 - 0.06 * q, 0.18 + 0.38 * q])
            elif kind == 'clap':
                q = 0.5 + 0.5 * s1
                lw = np.array([0.04 + 0.32 * q, sh_y - 0.12, 0.30])
                rw = np.array([-0.04 - 0.32 * q, sh_y - 0.12, 0.30])
            elif kind == 'overhead_press':
                q = 0.5 - 0.5 * math.cos(1.2 * math.pi * freq * t + phi0)
                lw = np.array([sh_half * 1.35, sh_y + 0.02 + 0.42 * q, 0.05])
                rw = np.array([-sh_half * 1.35, sh_y + 0.02 + 0.42 * q, 0.05])
            elif kind == 'jumping_jacks':
                q = 0.5 - 0.5 * math.cos(1.5 * math.pi * freq * t + phi0)
                sh_y += 0.08 * q
                hip_y += 0.08 * q
                lw = np.array([sh_half * (1.2 + 0.8 * math.sin(math.pi * q)), sh_y - 0.42 + 0.90 * q, 0.05])
                rw = np.array([-sh_half * (1.2 + 0.8 * math.sin(math.pi * q)), sh_y - 0.42 + 0.90 * q, 0.05])
            elif kind == 'talking_gestures':
                lw = np.array([sh_half * (0.7 + 0.5 * s1), sh_y - 0.25 + 0.14 * math.sin(1.7 * freq * t), 0.22 + 0.15 * s2])
                rw = np.array([-sh_half * (0.7 + 0.5 * math.cos(1.3 * freq * t)), sh_y - 0.24 + 0.14 * s1, 0.22 + 0.15 * math.sin(1.9 * freq * t)])
            else:  # cam_shake_stand
                lw = np.array([sh_half * 1.12, hip_y + 0.02, 0.04])
                rw = np.array([-sh_half * 1.12, hip_y + 0.02, 0.04])

            ls = np.array([sh_half + sx, sh_y, lz])
            rs = np.array([-sh_half + sx, sh_y, lz])
            le = ik_2bone(ls, lw, L1, L2, lh_hint)
            re = ik_2bone(rs, rw, L1, L2, rh_hint)
            pts3[i] = [
                [sx, sh_y + head_up, lz + 0.08],
                ls, rs, le, re, lw, rw,
                [sh_half * 0.85 + sx, hip_y, 0.0],
                [-sh_half * 0.85 + sx, hip_y, 0.0],
            ]

    close_up = kind in ('wave_close_front', 'desk_sit_wave', 'face_touch_wave')
    bias = 'side' if kind == 'standing_wave_side' else ('front' if close_up else mode_bias)
    cam_pos, target, roll, fov, aspect = random_camera(rng, mode_bias=bias, close_up=close_up)
    cy = float(pts3[:, LS, 1].mean()) - 0.12
    target = np.array([rng.uniform(-0.14, 0.14), cy + rng.uniform(-0.12, 0.12), rng.uniform(-0.12, 0.12)])
    cam_pos[1] = max(0.08, cy + rng.uniform(-0.35, 0.75))
    xy = project_3d(pts3, cam_pos, target, roll, fov, aspect)

    if kind in ('cam_shake_stand', 'cam_shake_plank'):
        sf = rng.uniform(0.6, 2.2)
        xy[:, :, 0] += (rng.uniform(0.02, 0.12) * np.sin(2.0 * math.pi * sf * ts + phi0))[:, None].astype(np.float32)
        xy[:, :, 1] += (rng.uniform(0.04, 0.22) * np.sin(2.0 * math.pi * sf * ts + phi0 * 1.3))[:, None].astype(np.float32)

    if rng.random() < 0.5:
        xy[:, :, 0] = 1.0 - xy[:, :, 0]
        for a, b in ((LS, RS), (LE, RE), (LW, RW), (LH, RH)):
            xy[:, [a, b]] = xy[:, [b, a]]

    xy_n, sc = add_movenet_noise(rng, xy, is_plank, (force_hide_hips or close_up))
    return xy_n, sc, ts, phases, is_pu


def sigmoid(z):
    return 1.0 / (1.0 + np.exp(-np.clip(z, -20.0, 20.0)))


def forward_mlp(Xb, params):
    W1, b1, W2, b2, W3, b3, W4, b4 = params
    z1 = Xb @ W1 + b1; a1 = np.maximum(0.0, z1)
    z2 = a1 @ W2 + b2; a2 = np.maximum(0.0, z2)
    z3 = a2 @ W3 + b3; a3 = np.maximum(0.0, z3)
    return z1, a1, z2, a2, z3, a3, sigmoid(a3 @ W4 + b4)


def run_agent_sim(xy, sc, ts, mu, sd, params):
    feats = extract_seq_features(xy, sc, ts)
    out = forward_mlp(np.clip((feats - mu) / sd, -8.0, 8.0), params)[-1]
    ph_raw, pu_raw = out[:, 0], out[:, 1]
    ph_ema = 0.0
    pu_ema = 0.0
    state = 'up'
    count = 0
    dh = 0.0
    uh = 0.0
    lt = float(ts[0])
    t0 = lt
    last_rep_t = -999.0
    for i in range(len(ts)):
        t = float(ts[i])
        dt = max(0.01, min(0.25, t - lt))
        lt = t
        ph_ema += 0.42 * (float(ph_raw[i]) - ph_ema)
        pu_ema += 0.30 * (float(pu_raw[i]) - pu_ema)
        if (t - t0) < 0.45 or pu_ema < 0.68:
            dh = 0.0
            state = 'up'
            continue
        if state == 'up':
            if ph_ema >= 0.62:
                dh += dt
                if dh >= 0.06:
                    state = 'down'
                    uh = 0.0
            else:
                dh = 0.0
        else:
            if ph_ema <= 0.35:
                uh += dt
                if uh >= 0.06 and (t - last_rep_t) >= 0.55:
                    state = 'up'
                    count += 1
                    last_rep_t = t
                    dh = 0.0
            else:
                uh = 0.0
    return count, float(pu_raw.mean())


def main():
   def save_model(out_path, mu, sd, params, best_score, cycle, ep):
    def fmt_arr(a):
        return np.round(a.astype(np.float64), 5).tolist()

    W1_b, b1_b, W2_b, b2_b, W3_b, b3_b, W4_b, b4_b = params
    model = {
        "version": 1,
        "feat_dim": FEAT_DIM,
        "win_sec": WIN_SEC,
        "vel_dt": VEL_DT,
        "arch": [FEAT_DIM, 96, 64, 32, 2],
        "meta": {"best_score": round(float(best_score), 6), "cycle": cycle, "epoch": ep},
        "mu": fmt_arr(mu),
        "sd": fmt_arr(sd),
        "layers": [
            {"W": fmt_arr(W1_b), "b": fmt_arr(b1_b)},
            {"W": fmt_arr(W2_b), "b": fmt_arr(b2_b)},
            {"W": fmt_arr(W3_b), "b": fmt_arr(b3_b)},
            {"W": fmt_arr(W4_b), "b": fmt_arr(b4_b)},
        ],
    }
    tmp_path = out_path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(model, f, separators=(",", ":"))
    os.replace(tmp_path, out_path)  # atomic write so file is never corrupted


def run_eval_sim(rng, mu, sd, best_params):
    print("\n--- End-to-End Agent Sim Check ---")
    pos_tests = [
        ("regular/front", 'regular', 'front', False),
        ("regular/side", 'regular', 'side', False),
        ("regular/34 (no hips)", 'regular', '34', True),
        ("knee/34", 'knee', '34', False),
        ("incline/front", 'incline', 'front', False),
        ("decline/side", 'decline', 'side', False),
        ("wide/front", 'wide', 'front', False),
        ("diamond/front", 'diamond', 'front', False),
        ("partial/34", 'partial', '34', False),
        ("fast/front", 'fast', 'front', False),
        ("slow/side", 'slow', 'side', False),
    ]
    for label, style, bias, hide_hips in pos_tests:
        reps_list, pu_list = [], []
        for _ in range(10):
            xy, sc, ts, _, _ = gen_pushup_seq(rng, style=style, mode_bias=bias, force_hide_hips=hide_hips)
            c, pm = run_agent_sim(xy, sc, ts, mu, sd, best_params)
            reps_list.append(c)
            pu_list.append(pm)
        print(f"  [POS] {label:22s}: avg_reps={np.mean(reps_list):.2f} | mean_pu={np.mean(pu_list):.3f}")

    neg_tests = [
        'wave_1_mid', 'wave_close_front', 'desk_sit_wave',
        'bicep_curl', 'tricep_push', 'bow_nod',
        'squat', 'clap', 'plank_wave', 'cam_shake_stand', 'cam_shake_plank',
    ]
    total_fp = 0
    for kind in neg_tests:
        fps, pu_list = 0, []
        for _ in range(10):
            xy, sc, ts, _, _ = gen_negative_seq(rng, kind=kind)
            c, pm = run_agent_sim(xy, sc, ts, mu, sd, best_params)
            if c > 0:
                fps += 1
            pu_list.append(pm)
        total_fp += fps
        print(f"  [NEG] {kind:22s}: false_rep_seqs={fps:2d}/10 | mean_pu={np.mean(pu_list):.3f}")
    print(f"Total hard-negative sequences with >=1 false rep: {total_fp}/{len(neg_tests) * 10}")


def main():
    t0 = time.time()
    rng = np.random.default_rng(SEED)
    out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pushup-agent-model.json")

    def build_dataset(n_pos, n_neg):
        seqs_X, seqs_ph, seqs_pu = [], [], []
        for _ in range(n_pos):
            xy, sc, ts, ph, pu = gen_pushup_seq(rng)
            seqs_X.append(extract_seq_features(xy, sc, ts))
            seqs_ph.append(ph)
            seqs_pu.append(pu)
        for _ in range(n_neg):
            xy, sc, ts, ph, pu = gen_negative_seq(rng)
            seqs_X.append(extract_seq_features(xy, sc, ts))
            seqs_ph.append(ph)
            seqs_pu.append(pu)
        return (
            np.concatenate(seqs_X, axis=0).astype(np.float32),
            np.concatenate(seqs_ph, axis=0).astype(np.float32),
            np.concatenate(seqs_pu, axis=0).astype(np.float32),
        )

    # Fixed validation set so best_score is always comparable across cycles
    X_va, yp_va, ypu_va = build_dataset(max(1, N_POS // 10), max(1, N_NEG // 10))
    # Initial training set
    X_tr, yp_tr, ypu_tr = build_dataset(N_POS, N_NEG)

    print(f"Initial dataset: {X_tr.shape[0] + X_va.shape[0]:,} frames "
          f"in {time.time() - t0:.1f}s | pos_ratio={ypu_tr.mean():.3f}")

    mu = X_tr.mean(axis=0)
    sd = np.maximum(X_tr.std(axis=0), 1e-3)
    X_tr_n = np.clip((X_tr - mu) / sd, -8.0, 8.0)
    X_va_n = np.clip((X_va - mu) / sd, -8.0, 8.0)

    def init_l(fi, fo):
        return (rng.normal(0.0, math.sqrt(2.0 / fi), (fi, fo)).astype(np.float32),
                np.zeros(fo, dtype=np.float32))

    W1, b1 = init_l(FEAT_DIM, 96)
    W2, b2 = init_l(96, 64)
    W3, b3 = init_l(64, 32)
    W4, b4 = init_l(32, 2)
    params = [W1, b1, W2, b2, W3, b3, W4, b4]
    m = [np.zeros_like(p) for p in params]
    v = [np.zeros_like(p) for p in params]

    best_score = 1e9
    best_params = [p.copy() for p in params]
    step = 0
    cycle = 0
    global_ep = 0

    print(f"Starting continuous training (press Ctrl+C to stop). Saving best to {out_path}")

    try:
        while True:
            cycle += 1
            n_tr = X_tr_n.shape[0]
            # Decay peak LR gently across cycles for finer convergence
            cycle_lr = max(5e-4, LR * (0.92 ** (cycle - 1)))

            for ep in range(1, EPOCHS + 1):
                global_ep += 1
                order = rng.permutation(n_tr)
                lr_ep = cycle_lr * (0.5 * (1.0 + math.cos(math.pi * (ep - 1) / EPOCHS))) + 1.5e-4

                for s in range(0, n_tr, BATCH_SIZE):
                    bi = order[s:s + BATCH_SIZE]
                    Xb = X_tr_n[bi]
                    tp = yp_tr[bi]
                    tu = ypu_tr[bi]
                    nb = float(len(bi))

                    z1, a1, z2, a2, z3, a3, out = forward_mlp(Xb, params)
                    pp, pu = out[:, 0], out[:, 1]

                    # Strong penalty on false positives (waving/curls/bowing -> pushup)
                    fp_weight = np.where(tu < 0.5, 1.60, 1.0).astype(np.float32)
                    d_pu = (pu - tu) * fp_weight / nb
                    ph_weight = np.where(tu > 0.5, 1.50, 0.55).astype(np.float32)
                    d_ph = 2.0 * (pp - tp) * pp * (1.0 - pp) * ph_weight / nb
                    dz4 = np.stack([d_ph, d_pu], axis=1)

                    gW4 = a3.T @ dz4; gb4 = dz4.sum(axis=0)
                    dz3 = (dz4 @ params[6].T) * (z3 > 0); gW3 = a2.T @ dz3; gb3 = dz3.sum(axis=0)
                    dz2 = (dz3 @ params[4].T) * (z2 > 0); gW2 = a1.T @ dz2; gb2 = dz2.sum(axis=0)
                    dz1 = (dz2 @ params[2].T) * (z1 > 0); gW1 = Xb.T @ dz1; gb1 = dz1.sum(axis=0)

                    grads = [
                        gW1 + 1e-4 * params[0], gb1,
                        gW2 + 1e-4 * params[2], gb2,
                        gW3 + 1e-4 * params[4], gb3,
                        gW4 + 1e-4 * params[6], gb4,
                    ]
                    step += 1
                    b1c = 1.0 - 0.9 ** step
                    b2c = 1.0 - 0.999 ** step
                    for idx_p in range(8):
                        m[idx_p] = 0.9 * m[idx_p] + 0.1 * grads[idx_p]
                        v[idx_p] = 0.999 * v[idx_p] + 0.001 * (grads[idx_p] * grads[idx_p])
                        params[idx_p] -= lr_ep * (m[idx_p] / b1c) / (np.sqrt(v[idx_p] / b2c) + 1e-8)

                ov = forward_mlp(X_va_n, params)[-1]
                pm = ypu_va > 0.5
                nm = ~pm
                fpr = float((ov[nm, 1] >= 0.5).mean()) if nm.any() else 0.0
                fnr = float((ov[pm, 1] < 0.5).mean()) if pm.any() else 0.0
                ph_mae = float(np.abs(ov[pm, 0] - yp_va[pm]).mean()) if pm.any() else 0.0
                score = fpr * 3.0 + fnr * 1.5 + ph_mae

                if score < best_score:
                    best_score = score
                    best_params = [p.copy() for p in params]
                    save_model(out_path, mu, sd, best_params, best_score, cycle, ep)
                    print(f"[NEW BEST] c{cycle} ep{ep:2d} (tot {global_ep}): "
                          f"score={score:.4f} | FPR={fpr:.4f} | FNR={fnr:.4f} | phMAE={ph_mae:.4f}")
                elif ep in (1, 10, 20, EPOCHS):
                    acc = float(((ov[:, 1] >= 0.5) == pm).mean())
                    print(f"           c{cycle} ep{ep:2d} (tot {global_ep}): "
                          f"acc={acc:.4f} | score={score:.4f} | FPR={fpr:.4f} | FNR={fnr:.4f} | phMAE={ph_mae:.4f}")

            # Generate fresh synthetic sequences before the next cycle so it keeps improving
            print(f"--- Cycle {cycle} done ({time.time() - t0:.1f}s). Generating fresh data... ---")
            X_tr, yp_tr, ypu_tr = build_dataset(N_POS, N_NEG)
            X_tr_n = np.clip((X_tr - mu) / sd, -8.0, 8.0)

    except KeyboardInterrupt:
        print(f"\nStopped by user at cycle {cycle}, epoch {global_ep}. Best score: {best_score:.4f}")
        run_eval_sim(rng, mu, sd, best_params)
        if os.path.exists(out_path):
            size_kb = os.path.getsize(out_path) / 1024.0
            print(f"\nSaved best model to {out_path} ({size_kb:.1f} KB) | total_time={time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
