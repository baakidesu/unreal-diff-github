/**
 * Python run by `UnrealEditor-Cmd -run=pythonscript`. It loads each requested
 * asset with the engine itself and writes the engine's own text export of it,
 * so the result is exactly what Unreal understands the Blueprint to be.
 *
 * The job (which assets, where to write) is passed as a JSON file whose path
 * is in the BPDIFF_JOB environment variable.
 */
export const exportScript = `import json
import os
import traceback
import unreal

job_path = os.environ["BPDIFF_JOB"]
with open(job_path, "r") as f:
    job = json.load(f)

results = []
for item in job["assets"]:
    entry = {"package": item["package"], "ok": False, "error": ""}
    try:
        asset = unreal.load_asset(item.get("object") or item["package"])
        if asset is None:
            raise Exception("Unreal could not load " + item["package"])

        task = unreal.AssetExportTask()
        task.object = asset
        task.filename = item["out"]
        task.automated = True
        task.prompt = False
        task.replace_identical = True
        task.write_empty_files = False

        exported = bool(unreal.Exporter.run_asset_export_task(task))
        if not exported or not os.path.exists(item["out"]):
            raise Exception("The T3D exporter produced no output")
        entry["ok"] = True
    except Exception:
        entry["error"] = traceback.format_exc()
    results.append(entry)

with open(job["result"], "w") as f:
    json.dump(results, f)
`
