#!/bin/sh
# Runs the Python and JavaScript test suites from the project root.
set -e
cd "$(dirname "$0")"
python3 -m unittest discover -s tests -p "test_backend.py"
node tests/test_app.js
