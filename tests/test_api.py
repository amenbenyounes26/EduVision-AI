from io import BytesIO
from backend.app import app

def test_health():
    response = app.test_client().get("/api/health")
    assert response.status_code == 200
    assert response.get_json()["status"] == "success"

def test_reject_invalid_image_extension():
    response = app.test_client().post(
        "/api/capture/image",
        data={"file": (BytesIO(b"not an image"), "fake.exe")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 415

def test_reject_invalid_session_id():
    response = app.test_client().post(
        "/api/capture/image?session_id=../../bad",
        data=b"bad",
        content_type="image/jpeg",
    )
    assert response.status_code == 400
