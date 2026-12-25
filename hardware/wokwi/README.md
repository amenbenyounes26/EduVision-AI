# Wokwi simulation

Online project: https://wokwi.com/projects/483750437542796289

The simulated ESP32 and EduVision talk in both directions through a public MQTT broker. No paid gateway is needed.

| Action | Effect |
| --- | --- |
| Camera (the black lens on the ov2640, GPIO 4) | click it to start or stop a recording |
| Green button (GPIO 4) | same as the camera; the blue LED is on while recording. When EduVision does not answer, the board simulates the recording alone |
| Red button (GPIO 16) | takes a picture of the whiteboard and files it in the current course |
| "Start recording" in EduVision (IoT device) | the device receives `start`, answers `recording`, then the camera starts |
| "Stop recording" in EduVision | the device receives `stop`, answers `idle`, the video enters the normal processing |
| Simulation stopped or connection lost | EduVision is told by the broker (last will), stops, and keeps what was recorded |

## What is simulated and what is real

Wokwi has no camera: the `ov2640` drawn in the project is a custom chip without an image sensor. The device
decides *when* to record; the pictures and the sound come from the camera and microphone of the computer.
Wokwi gives custom chips no click event, so the lens is a push button placed on the chip and wired like the green one
(`diagram.json`). On a real ESP32-CAM, the same MQTT messages can be used unchanged.

## Use

1. Open EduVision (it must stay open: it owns the camera).
2. Open the Wokwi project, press play and keep that tab visible (browsers slow down hidden tabs).
3. Wait for `MQTT... connected, ready` in the serial monitor. EduVision shows "Device online".

## Troubleshooting

- `WiFi....` for more than 45 seconds: the internet gateway of Wokwi did not answer; restart the simulation.
- Nothing arrives in EduVision: the topic must be the same in `sketch.ino` and in Settings, IoT and Wokwi.
- "The device did not confirm the start in time": the simulation is slow; raise the allowed time in the settings.
- Library needed in Wokwi: `PubSubClient`.

## Security

The broker is public and the Wokwi project too: anyone who reads the topic can ask EduVision for a picture or a
recording while it is open (the files stay on your computer, they are not sent to the broker). To prevent it, turn off
"Let the device use the camera" in the settings, or use a private copy of the project with another topic.
