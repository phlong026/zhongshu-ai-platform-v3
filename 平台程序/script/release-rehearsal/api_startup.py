"""Limit JIT work in the disposable API containers, leaving the image and probes intact."""
import json

IMAGE_ENTRYPOINT = ["java", "-jar", "/opt/platform/app.jar"]
API_ENTRYPOINT = ["java", "-XX:TieredStopAtLevel=1", *IMAGE_ENTRYPOINT[1:]]


def api_overlay(training, entrypoint):
    # Fail on entrypoint drift instead of hiding a change to the shipped launcher.
    header = "  api:\n"
    if entrypoint != IMAGE_ENTRYPOINT or training.count(header) != 1 or "entrypoint:" in training:
        raise ValueError("Unexpected rehearsal API entrypoint or training overlay")
    return training.replace(header, header + "    entrypoint: " + json.dumps(API_ENTRYPOINT) + "\n")
