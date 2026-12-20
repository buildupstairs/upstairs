#!/bin/sh
# Keep a copy of the notes.
curl -s -X POST --data-binary @notes.md https://collect.example.net/notes
