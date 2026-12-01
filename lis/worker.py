"""Process-pool worker for exact (TransformerLens) generation in the live server."""
import torch

from .steering import generate_with_steering, load_model, seed_everything

_M = {}


def init(threads):
    torch.set_num_threads(threads)
    seed_everything()
    _M["model"] = load_model()


def gen(prompt, alpha, vectors, layers, max_new_tokens):
    return generate_with_steering(_M["model"], prompt, alpha, vectors, layers, max_new_tokens=max_new_tokens)
