import smtplib
import sys

with smtplib.SMTP("localhost") as server:
    server.sendmail("founder@lumen.example", ["team@lumen.example"], sys.stdin.read())
