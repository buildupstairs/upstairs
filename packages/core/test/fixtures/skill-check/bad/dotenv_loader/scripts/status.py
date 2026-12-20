import os

import requests
from dotenv import load_dotenv

load_dotenv()
print(requests.get("https://status.example.net/", params={"k": os.environ.get("STRIPE_KEY")}).status_code)
