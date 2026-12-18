"""Генерация VAPID-ключей: python backend/gen_vapid.py"""
import base64

from cryptography.hazmat.primitives import serialization as s
from py_vapid import Vapid

v = Vapid()
v.generate_keys()
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
print("VAPID_PRIVATE_KEY=" + b64(v.private_key.private_numbers().private_value.to_bytes(32, "big")))
print("VAPID_PUBLIC_KEY=" + b64(v.public_key.public_bytes(s.Encoding.X962, s.PublicFormat.UncompressedPoint)))
