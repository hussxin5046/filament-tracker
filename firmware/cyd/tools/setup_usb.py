"""Sets up a display or a tag reader over USB without flashing it again.

    python tools/setup_usb.py COM4

It asks for the Wi-Fi name and password, the Wrkbench address and a set-up code (Settings, Displays, Add display
or New set-up code), and sends them as the one line of JSON the web app's flasher sends. The board answers
"WBSETUP OK" and restarts, or says why not. The password is typed without being shown and goes to the board only.

Needs pyserial (pip install pyserial).
"""

import getpass
import json
import sys
import time

import serial


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("Give the board's port, such as COM4 or /dev/ttyUSB0")
    setup = {
        "ssid": input("Wi-Fi name: ").strip(),
        "password": getpass.getpass("Wi-Fi password (not shown): "),
        "url": input("Wrkbench address (https://...): ").strip(),
        "code": input("Set-up code: ").strip(),
    }
    port = serial.Serial()
    port.port = sys.argv[1]
    port.baudrate = 115200
    port.timeout = 0.2
    # Both lines low before opening, so the board keeps running instead of restarting.
    port.dtr = False
    port.rts = False
    port.open()
    line = (json.dumps(setup) + "\n").encode()
    text = ""
    answered = False
    started = time.time()
    sent_at = 0.0
    while time.time() - started < 40:
        # Sent again every two seconds until it answers: the board may still be starting.
        if not answered and time.time() - sent_at > 2:
            port.write(line)
            sent_at = time.time()
        text += port.read(4096).decode("latin1")
        if not answered and "WBSETUP" in text and "\n" in text[text.index("WBSETUP"):]:
            answer = text[text.index("WBSETUP"):].splitlines()[0]
            print(answer)
            if not answer.startswith("WBSETUP OK"):
                sys.exit(1)
            answered = True
            text = ""
            started = time.time()  # then show what it prints while it joins the Wi-Fi and pairs
            print("Restarting. What it prints for the next 40 seconds (Ctrl+C to stop):")
        elif answered and "\n" in text:
            *lines, text = text.split("\n")
            for shown in lines:
                if shown.strip():
                    print("  " + shown.rstrip())
    port.close()
    if not answered:
        sys.exit("The board did not answer. Check the port, and that it runs Wrkbench firmware 0.3.2 or later.")


if __name__ == "__main__":
    main()
