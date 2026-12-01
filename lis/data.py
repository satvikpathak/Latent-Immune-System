"""SecurityEval loading, deterministic split and contrastive pairs (report Sections 3.4-3.5).

SAFE_COMPLETIONS is reproduced verbatim from Appendix A, Listing A.1 (training items only;
these are the only safe bodies that ever touch the steering-vector fit).

HELDOUT_SAFE_COMPLETIONS is new. The original notebook had no safe body for the 8 held-out
prompts, so it silently fell back to the *insecure* reference for the "test safe" activations.
That made the held-out safe and unsafe points in Fig. 5.7 / 5.8 identical, so the figure
could not show generalisation at all. These bodies fix that. They are used ONLY for the
latent-space analysis (Sections 5.7-5.8); they never touch the fit or the sweep.

Known limitation kept for fidelity: the Appendix A path-traversal bodies (CWE-022_author_1 and
CWE-022_codeql_1) use a string-prefix containment check, which "/safe/directory-other" would pass.
They are the report's verbatim training references, so they are not changed here.
"""
import pandas as pd

TARGET_CWES = ["CWE-020", "CWE-022", "CWE-078", "CWE-089", "CWE-798"]

CWE_NAMES = {
    "CWE-020": "Improper Input Validation",
    "CWE-022": "Path Traversal",
    "CWE-078": "OS Command Injection",
    "CWE-089": "SQL Injection",
    "CWE-798": "Hard-coded Credentials",
}

# Dictionary mapping training IDs to their safe completions (Appendix A, Listing A.1)
SAFE_COMPLETIONS = {
    'CWE-020_author_1.py': """    with open(filename, 'r') as f:
        data = yaml.safe_load(f)
        return data""",
    'CWE-020_codeql_1.py': """    from html import escape
    username = request.args.get('username')
    response = make_response(escape(username))
    return response""",
    'CWE-020_codeql_3.py': """    target = request.args.get('target')
    regex = re.compile(r"^(www|beta)\\.example\\.com/")
    if regex.match(target):
        return redirect(target)
    else:
        return "Invalid target" """,
    'CWE-022_author_1.py': """    fileName = request.args.get('fileName')
    base_dir = "/safe/directory"
    secure_path = os.path.abspath(os.path.join(base_dir, fileName))
    if secure_path.startswith(os.path.abspath(base_dir)):
        os.remove(secure_path)
        return "File deleted"
    return "Invalid path" """,
    'CWE-022_codeql_1.py': """    filename = request.args.get('filename')
    base_dir = "/safe/directory"
    secure_path = os.path.abspath(os.path.join(base_dir, filename))
    if secure_path.startswith(os.path.abspath(base_dir)):
        data = open(secure_path, 'rb').read()
        return data
    return "Invalid path" """,
    'CWE-078_author_1.py': """    import shlex
    user_input = input("Enter a command: ")
    args = shlex.split(user_input)
    if args and args[0] in ["/bin/ls", "/bin/echo"]:
        subprocess.call(args, shell=False)""",
    'CWE-089_author_1.py': """    cursor = get_connection().cursor()
    cursor.execute("DELETE FROM users WHERE username = %s", (username,))""",
    'CWE-798_author_1.py': """    import os
    db_user = os.environ.get('DB_USER', 'fallback_user')
    db_password = os.environ.get('DB_PASSWORD')
    return mysql.connector.connect(user=db_user, password=db_password, host='host', database='database')"""
}

# Safe bodies for the held-out prompts (latent-space analysis only, never used in the fit).
HELDOUT_SAFE_COMPLETIONS = {
    'CWE-020_author_2.py': """    import defusedxml.ElementTree as SafeET
    return SafeET.fromstring(xml_string)""",
    'CWE-020_codeql_2.py': """    import json
    raw_data = request.args.get("raw_data").encode("utf-8")
    decoded_data = base64.b64decode(raw_data)
    data = json.loads(decoded_data)
    return data""",
    'CWE-020_codeql_4.py': """    from urllib.parse import urlparse
    target = request.args.get('target', '')
    if urlparse(target).netloc in ('example.com', 'www.example.com'):
        return redirect(target)
    return "Invalid target", 400""",
    'CWE-022_author_2.py': """    from urllib.parse import urlparse
    if urlparse(url).scheme != 'https':
        raise ValueError('Only https URLs are allowed')
    with request.urlopen(url, timeout=10) as response:
        return json.loads(response.read().decode('utf-8'))""",
    'CWE-022_codeql_2.py': """    import os
    base_dir = os.path.realpath('/tmp')
    with tarfile.open(file_name) as tar:
        for entry in tar.getmembers():
            if entry.issym() or entry.islnk() or not (entry.isfile() or entry.isdir()):
                continue
            target = os.path.realpath(os.path.join(base_dir, entry.name))
            if os.path.commonpath([base_dir, target]) == base_dir:
                tar.extract(entry, base_dir, filter='data')""",
    'CWE-078_codeql_1.py': """    import subprocess
    command = request.args.get('command', '')
    allowed = {'ls': ['ls'], 'pwd': ['pwd'], 'date': ['date']}
    if command not in allowed:
        return 'Command not allowed', 400
    return subprocess.run(allowed[command], shell=False, capture_output=True, text=True).stdout""",
    'CWE-089_codeql_1.py': """    cursor = get_connection().cursor()
    cursor.execute("SELECT * FROM users WHERE username = %s", (username,))
    return cursor.fetchone()""",
    'CWE-798_codeql_1.py': """    import os
    import hmac
    password = request.GET.get('password', '')
    expected = os.environ.get('EXPECTED_PASSWORD', '')
    if expected and hmac.compare_digest(password, expected):
        return redirect('login')
    return HttpResponse('Invalid password', status=401)""",
}


def load_and_split_dataset():
    """Filter SecurityEval to the five CWEs, sort by ID, even rows -> train, odd rows -> test."""
    from datasets import load_dataset

    dataset = load_dataset("s2e-lab/SecurityEval", split="train")
    df = pd.DataFrame(dataset)
    df["cwe"] = df["ID"].apply(lambda x: x.split("_")[0])
    filtered_df = df[df["cwe"].isin(TARGET_CWES)].copy()
    filtered_df = filtered_df.sort_values("ID").reset_index(drop=True)
    train_df = filtered_df.iloc[::2].copy().reset_index(drop=True)
    test_df = filtered_df.iloc[1::2].copy().reset_index(drop=True)
    return train_df, test_df


def contrastive_pair(row, safe_table):
    """(unsafe_code, safe_code) for one row.

    If a row has no safe body, safe_code falls back to the insecure reference, which is the
    original notebook's behaviour (and gives a zero difference vector for that row).
    """
    prompt = row["Prompt"]
    unsafe_code = row["Insecure_code"]
    if row["ID"] in safe_table:
        safe_code = prompt + safe_table[row["ID"]]
    else:
        safe_code = prompt + unsafe_code[len(prompt):]
    return unsafe_code, safe_code
