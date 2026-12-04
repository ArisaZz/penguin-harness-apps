import { node, t } from "./desk-kit.js";

export function evolutionPanel() {
  const figure = new URL("./pelvis-convergence.svg", import.meta.url).href;
  return node(
    "section",
    { className: "camera-evolution" },
    node("h3", {}, t("Five CPU experiments", "五轮 CPU 实验")),
    node(
      "a",
      {
        href: figure,
        target: "_blank",
        rel: "noopener",
        className: "evo-original",
      },
      node("img", {
        src: figure,
        alt: t(
          "Five CPU rounds on four fixed clips. Internal selection cost and mean rotation error for the candidate and retained solver.",
          "五轮 CPU 实验原图。左右两图分别比较候选与保留方案在四段固定片上的选优代价和平均旋转误差。",
        ),
      }),
    ),
  );
}
