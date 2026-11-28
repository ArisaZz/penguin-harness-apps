import { button, node, t } from "./desk-kit.js";

export function worldPreview(data) {
  const world = data?.world;
  if (!world?.camera_positions) return null;
  return {
    frames: data.frames.map((frame, i) => ({
      frame: frame.frame,
      shot: frame.shot,
      position: world.camera_positions[i],
      quaternion: world.camera_quaternions[i],
      subjectPosition: world.subject_positions[i],
    })),
    isWorld: true,
    jumps: world.diagnostics.world_jumps.concat(
      world.diagnostics.world_subject_jumps ?? [],
    ),
    ground: -0.53 * data.subject_height_m,
  };
}

const warnings = {
  weak_background: t(
    "The background offers too few reliable ground features. Sky, water and haze can weaken monocular tracking.",
    "地面参考不足。天空、水面或雾气会降低单目反求的可信度。",
  ),
  metric_unobservable: t(
    "Metric camera motion cannot be determined from this background.",
    "这段背景无法确定米制机位运动。",
  ),
  stationary_background_drift: t(
    "Estimated translation exceeds the drift allowance for a stationary camera.",
    "静止背景下的估计位移超过漂移阈值。",
  ),
  world_high_frequency: t(
    "World motion still has high-frequency variation. The foreground mask may be leaking or the rig may be shaking.",
    "世界系仍有高频波动。人物可能混入背景特征，也可能是机架抖动。",
  ),
  shot_cut: t(
    "A cut breaks the shared world reference.",
    "镜头切换会中断世界坐标参考。",
  ),
  estimated_intrinsics: t(
    "The focal length comes from the video estimate or its default.",
    "焦距来自视频估计或默认值。",
  ),
  background_gaps: t(
    "Too many consecutive intervals lack usable background.",
    "连续多帧缺少可用背景。",
  ),
  interpolated_motion: t(
    "Short gaps in background tracking are interpolated.",
    "背景跟踪的短时空缺由插值补齐。",
  ),
  subject_anchor_missing: t(
    "No reliable pelvis was available to anchor the world origin.",
    "没有可靠的骨盆观测可用作世界原点。",
  ),
};

const confidence = {
  trusted: t("Trusted", "可信"),
  general: t("Moderate", "一般"),
  low: t("Low confidence", "低可信"),
};
const states = {
  stationary_or_pan: t("Stationary or pan in place", "近似固定机位／原地摇摄"),
  translation_supported: t(
    "Background supports translation",
    "背景支持机位平移",
  ),
  translation_unresolved: t("Translation unresolved", "平移未确定"),
};

const fixed = (value, digits = 2) =>
  value == null ? "—" : value.toFixed(digits);
const percent = (value) =>
  value == null ? "—" : (100 * value).toFixed(0) + "%";

export function worldDiagnostics(seek) {
  const element = node("section", {
    className: "camera-world-check",
    hidden: true,
  });
  const title = node("strong");
  const summary = node("p");
  const notices = node("ul");
  const values = node("dl");
  const markers = node("div", { className: "camera-jumps" });
  element.append(title, summary, notices, values, markers);

  function update(data) {
    const d = data?.world?.diagnostics;
    element.hidden = !d;
    if (!d) return;
    title.textContent = confidence[d.confidence] ?? "—";
    title.dataset.confidence = d.confidence;
    summary.textContent = states[d.camera_state] ?? "";
    notices.replaceChildren(
      ...d.warnings.map((key) => node("li", {}, warnings[key] ?? key)),
    );
    notices.hidden = !d.warnings.length;
    const distribution = d.feature_band_counts;
    const total = distribution.upper + distribution.middle + distribution.lower;
    const root = d.same_cadence_high_frequency?.root;
    const world = d.same_cadence_high_frequency?.world;
    values.replaceChildren(
      ...[
        [
          t("Camera extent · world / pelvis", "机位幅度 · 世界／骨盆"),
          `${fixed(d.world_excursion_m)} / ${fixed(d.root_excursion_m)} m · ${percent(d.world_to_root_excursion_ratio)}`,
        ],
        [
          t(
            "Translation / camera height · near-zero intervals",
            "背景平移／机高 · 近零区间",
          ),
          `${fixed(d.translation_per_camera_height_p50, 4)} · ${percent(d.rotation_only_fraction)}`,
        ],
        [
          t("Directional speed / stationary drift", "单向速度／静止漂移"),
          `${fixed(d.trend_speed_mps, 3)} / ${fixed(d.drift_speed_mps, 3)} m/s`,
        ],
        [
          t(
            "Background inliers · median / interval",
            "有效背景点 · 每区间中位数",
          ),
          fixed(d.static_feature_count_p50, 0),
        ],
        [
          t("Image bands · upper / middle / lower", "有效点区域 · 上／中／下"),
          [distribution.upper, distribution.middle, distribution.lower]
            .map((value) => percent(total ? value / total : null))
            .join(" / "),
        ],
        [
          t("Weak detail / ground support", "低纹理面积／地面约束覆盖"),
          `${percent(d.weak_texture_fraction)} / ${percent(d.ground_coverage)}`,
        ],
        [
          t("Subject mask / end-point rejection", "人物遮罩面积／终点剔除"),
          `${percent(d.foreground_mask_fraction)} / ${percent(d.foreground_endpoint_rejected_fraction)}`,
        ],
        [
          t("Background residual P50/P90", "背景残差 P50/P90"),
          `${fixed(d.background_reprojection_px.p50)} / ${fixed(d.background_reprojection_px.p90)} px`,
        ],
        [
          t("High freq. motion · world / pelvis", "位移高频 · 世界／骨盆"),
          `${fixed(world?.translation_m2_s2, 3)} / ${fixed(root?.translation_m2_s2, 3)} m²/s²`,
        ],
        [
          t("High freq. rotation · world / pelvis", "旋转高频 · 世界／骨盆"),
          `${fixed(world?.rotation_deg2_s2, 2)} / ${fixed(root?.rotation_deg2_s2, 2)} deg²/s²`,
        ],
      ].flatMap(([label, value]) => [
        node("dt", {}, label),
        node("dd", {}, value),
      ]),
    );
    const jumps = [];
    for (const [list, label] of [
      [d.world_jumps, t("World camera", "世界机位")],
      [d.world_subject_jumps, t("World subject", "世界人物")],
      [d.root_jumps, t("Pelvis", "骨盆系")],
    ]) {
      if (!list) continue;
      const frames = [...new Set(list.map((item) => item.frame))];
      for (const frame of frames)
        jumps.push(button(`${label} #${frame}`, () => seek(frame)));
    }
    markers.replaceChildren(
      ...(jumps.length
        ? [
            node("span", {}, t("Jumps · zero-based frame", "跳变 · 从 0 编号")),
            ...jumps,
          ]
        : [
            node(
              "span",
              {},
              t(
                "No jumps detected in the available paths",
                "可用轨迹未检出跳变",
              ),
            ),
          ]),
    );
  }
  return { element, update };
}
