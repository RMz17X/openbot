#!/usr/bin/env bash
# Build the OpenBot X release APK inside the apk-runner Incus container.
#
# The container has JDK 17 and the host Android SDK mounted at /workspaces.
# Gradle runs inside the container only: the host must never run a Gradle build
# (it burned 334% CPU and stalled the desktop on 2026-11-13).
set -euo pipefail

REPO=/workspaces/openbot-fork
APP=$REPO/apps/mobile
GRADLE_USER_HOME=${GRADLE_USER_HOME:-/workspaces/.offload/gradle-caches/openbotx}
export ANDROID_HOME=/workspaces/android-sdk
export ANDROID_SDK_ROOT=$ANDROID_HOME
export JAVA_HOME=/usr/local/bin/java
export CI=1 EXPO_NO_TELEMETRY=1

mkdir -p "$GRADLE_USER_HOME"
cd "$APP/android"

# The release keystore lives on the host mount; the passwords come from the
# environment, never from a tracked file.
export OPENBOTX_STORE_PASSWORD="${OPENBOTX_STORE_PASSWORD:?release keystore password is required}"
export OPENBOTX_KEY_PASSWORD="${OPENBOTX_KEY_PASSWORD:?release key password is required}"

exec ./gradlew \
  assembleRelease \
  --no-daemon \
  -PreactNativeArchitectures=arm64-v8a \
  -Dorg.gradle.jvmargs="-Xmx3g -XX:MaxMetaspaceSize=1g" \
  --console=plain
