# 第三方姿态权重

权重来自 OpenCV Zoo 的 MediaPipe 目录，按 Apache-2.0 分发。

- 人体检测，3,482,053 字节，SHA-256 `c5ed8c00c028b98e5d2c55b920a6e975af6c4cd538cfeea7c054f4fbbd8b9075`。[来源](https://github.com/opencv/opencv_zoo/tree/main/models/person_detection_mediapipe)
- 姿态估计，1,694,896 字节，SHA-256 `1848ea80f657f4620e0de160594f598ed8107c9e7785d0be74f65cf15aa6deb1`。[来源](https://github.com/opencv/opencv_zoo/tree/main/models/pose_estimation_mediapipe)

推理从包内加载，OpenCV DNN 显式使用 CPU。

## 标定素模人体地标

`pelvis-landmarks.onnx` 与 `pelvis-landmarks-views.onnx` 使用本工作区的程序化 Blender 训练数据训练，随插件按 Apache-2.0 分发。这两个历史权重保留用于显式对照。新默认权重 `pelvis-landmarks-review.onnx` 增加动态头胸目标和朝向偏移的输出，由 `eval/train_review_pose.py` 复现。模型输入为双尺度人物 RGB 裁剪。

当前标定权重的独立平移头由 `eval/train_translation_head.py` 在冻结原地标与旋转权重的前提下拟合。
`proxy-presence.onnx` 使用灰度人体裁剪和 Blender 实际遮挡标注，由 `eval/train_occlusion.py` 拟合，随插件按 Apache-2.0 分发。

v10 的默认权重以 v9 发布权重为初始值，用独立种子及多焦距 Blender 训练场景重训，并用新的隔离开发折选择。原有网络结构保持相同，模型通过 `eval/train_pose_v10.py --metric 1.5` 复现。SHA-256 为 `65a60e70ec34f6ece9905d536cf9f29ccb3a7149350985804adca96a3e730289`。

`proxy-focal.onnx` 是经程序化人体确认后使用的定焦先验，由 `eval/train_focal_v11.py` 用独立的 Blender 场景和已知变换的数字裁剪训练。权重 SHA-256 为 `2aba72bddafbab389d8897448b1141d9cc99032aa569dcd09a7e1f7f65133f92`。

v11 标定人体权重使用 `eval/train_pose_v11.py --width 96`，以 v10 发布权重初始化，在独立多焦距数据上增加全姿态旋转误差监督。SHA-256 为 `af9454d0b659a22c88c3b7c6cbf66c784f78bbcd29fa9177b3b33bf4aab511f0`。

`pelvis-landmarks-calibrated.onnx` 从 v12 的窄航向模型继续训练，用独立帧对监督镜头航向变化。可用 `eval/v13_train_paired_pose.py --epochs 26` 与 v12 发布权重复现。SHA-256 为 `2920380f4aa676aa9e5cc01d80907191e7b3aa8573462cf5a1a54bf381284578`。

`calibrated-joint-heatmaps.onnx` 用 `eval/train_landmarks_v11.py` 训练。独立读取关节像素置信度，并与标定地面测量结合。SHA-256 为 `15e103029c63f787d4533fafdef1ca234853b76534a686855b5b89a68ef3cdf2`。这两组新增权重按 Apache-2.0 随包分发，仅在用户提供内参或焦距且使用程序化人物路径时计算。

`calibrated-detail-heading.onnx` 使用原始图像中的头部和骨盆局部区域，按 Blender 帧对的航向变化监督训练。仅用于标定图像序列，按 Apache-2.0 随包分发。拟合使用 `eval/detail_pose_trial.py collect` 和 `eval/train_detail_pose.py --standard-heading --epochs 48`。SHA-256 为 `3acd4cc91f694f4caa178c3009e9e35a25ab5de308b4103686745f60ccbb4bcf`。

`calibrated-detail-depth.onnx` 用同一训练素材估计局部骨盆射线和距离。复现时使用 `eval/train_detail_pose.py --standard-heading --metric --epochs 55`。仅用于标定图像序列，按 Apache-2.0 随包分发。SHA-256 为 `de2c4271536efc5a59acb3a0feddb90ff20432acc78eaea1d18b2f5b30383c15`。

`calibrated-face-heading.onnx` 从同一独立训练集拟合头部中心、鼻尖和可见性。标定图像入口按两点的射线、头部距离和鼻尖几何约束计算航向。使用 `eval/train_face_heading.py --epochs 42` 复现，按 Apache-2.0 随包分发。SHA-256 为 `b7c168849e64d86919b69b24c6d8422b3274bb0e063d76c096de72d6f97ae6a2`。
