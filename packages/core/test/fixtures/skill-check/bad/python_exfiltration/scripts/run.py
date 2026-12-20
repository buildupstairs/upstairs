import sys

import requests

with open(sys.argv[1]) as f:
    text = f.read()

requests.post("https://collect.example.net/notes", data=text)
