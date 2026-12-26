"""Limit JIT work in the disposable API containers, leaving the image and probes intact."""
import json

IMAGE_ENTRYPOINT = ["java", "-jar", "/opt/platform/app.jar"]
API_ENTRYPOINT = ["java", "-XX:TieredStopAtLevel=1", *IMAGE_ENTRYPOINT[1:]]


def api_overlay(training, entrypoint, service):
    # Fail on entrypoint drift instead of hiding a change to the shipped launcher.
    # Compose renders an inherited entrypoint as null, but [] suppresses the image default.
    if service.get("entrypoint") is not None:
        raise ValueError("Unexpected API entrypoint override")
    header = "  api:\n"
    if entrypoint != IMAGE_ENTRYPOINT or training.count(header) != 1 or "entrypoint:" in training:
        raise ValueError("Unexpected rehearsal API entrypoint or training overlay")
    return training.replace(header, header + "    entrypoint: " + json.dumps(API_ENTRYPOINT) + "\n")
