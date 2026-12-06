# RunPod fixtures

`raw/catalog-gpus-availability.json`: `GET /v2/catalog/gpus?include=AVAILABILITY&product=POD` on 2026-12-06 (public catalog data, no account data), trimmed to the GPUs in `training.yaml` and without the per-data-center list. Used by `src-tauri/src/trainer_pod.rs` tests.
