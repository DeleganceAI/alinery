# DREAM PLAYBOOKS SUMMARY — 120 DREAM TRIALS ($14.6027) | GRAND TOTAL ALL RUNS: 856 TRIALS ($57.2442 / $100.00)

## DeepSeek-V4.1-Flash Coding on heldout-6 (Track A Baselines vs Dream Playbooks)
| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Mean USD | Mean Tok | Mean s | Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_dream_dev_opt` | 12 | 100.0% | 100.0% | 100.0% | 0.0% | $0.0634 | 1277253 | 180.0s | completed:12 |
| `fam_dream_developer` | 12 | 100.0% | 100.0% | 100.0% | 75.0% | $0.2235 | 5866658 | 440.8s | completed:3, budget_tokens:9 |
| `fam_dream_implementor` | 12 | 100.0% | 100.0% | 100.0% | 0.0% | $0.0668 | 1445623 | 197.1s | completed:12 |
| `fam_min2` | 18 | 100.0% | 100.0% | 100.0% | 0.0% | $0.0269 | 562570 | 123.0s | completed:18 |
| `fam_min3` | 18 | 100.0% | 100.0% | 100.0% | 0.0% | $0.0443 | 965951 | 183.3s | completed:18 |
| `fam_spec` | 18 | 5.6% | 0.0% | 28.7% | 100.0% | $0.1799 | 4035021 | 600.1s | budget_time:18 |
| `freeform_subagents` | 18 | 100.0% | 100.0% | 100.0% | 5.6% | $0.0433 | 1180963 | 190.0s | completed:17, budget_tokens:1 |
| `prompt_matched` | 18 | 100.0% | 100.0% | 100.0% | 0.0% | $0.0505 | 1072716 | 202.9s | completed:18 |
| `single_agent` | 18 | 94.4% | 83.3% | 94.4% | 5.6% | $0.0131 | 292810 | 61.7s | completed:18 |

## Inkling-2-Mini Coding on heldout-6 (Track B Baselines vs Dream Playbooks)
| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Mean USD | Mean Tok | Mean s | Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_dream_dev_opt` | 12 | 58.3% | 50.0% | 62.5% | 41.7% | $0.0802 | 1310757 | 419.7s | completed:7, stalled_nudges_exhausted:3, budget_time:2 |
| `fam_dream_developer` | 12 | 0.0% | 0.0% | 0.0% | 100.0% | $0.1966 | 4736643 | 566.8s | budget_time:10, budget_tokens:2 |
| `fam_dream_implementor` | 12 | 41.7% | 33.3% | 41.7% | 58.3% | $0.1147 | 1950804 | 530.3s | completed:5, stalled_nudges_exhausted:1, budget_time:6 |
| `fam_min2` | 18 | 50.0% | 16.7% | 52.8% | 55.6% | $0.0433 | 647708 | 295.8s | completed:9, stalled_nudges_exhausted:8, budget_time:1 |
| `fam_min3` | 18 | 44.4% | 33.3% | 44.4% | 61.1% | $0.0600 | 879358 | 392.1s | completed:7, stalled_nudges_exhausted:5, budget_time:6 |
| `freeform_subagents` | 18 | 50.0% | 33.3% | 50.0% | 55.6% | $0.0290 | 527884 | 155.1s | completed:17, budget_time:1 |
| `prompt_matched` | 18 | 50.0% | 33.3% | 50.0% | 77.8% | $0.0787 | 1224954 | 437.6s | budget_time:12, completed:6 |
| `single_agent` | 18 | 33.3% | 33.3% | 33.3% | 66.7% | $0.0133 | 138731 | 81.4s | completed:18 |

### Inkling-2-Mini Coding Contrasts (heldout-6, pass@1)
| Contrast | n | Delta | 95% CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `fam_dream_dev_opt` vs Baseline `fam_dream_developer` | 6 | +58.3 pp | [25.0, 91.7] pp | 0.1255 | 0.6274 |
| `fam_dream_dev_opt` vs `fam_dream_implementor` | 6 | +16.7 pp | [0.0, 33.3] pp | 0.5055 | 1.0000 |
| `fam_dream_dev_opt` vs `single_agent` | 6 | +25.0 pp | [0.0, 58.3] pp | 0.5055 | 1.0000 |
| `fam_dream_dev_opt` vs `fam_min2` | 6 | +8.3 pp | [-38.9, 55.6] pp | 0.8177 | 1.0000 |
| `fam_dream_implementor` vs `fam_dream_developer` | 6 | +41.7 pp | [8.3, 75.0] pp | 0.2522 | 1.0000 |

## DreamArchitect on v1-architect (4 Grounded Architecture Surveys, DeepSeek-V4.1-Flash)
| Arm | N | Mean ArchQ | pass@1 | pass^2 | Evid | Sym | Constr | Opts | Unread | Rub+Mmd | Brief | Favor | Mean USD | Mean s | Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `dream_arch_opt_arm_d` | 8 | 1.000 | 100.0% | 100.0% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | $0.0817 | 194.2s | completed:8 |
| `fam_dream_arch_opt` | 8 | 1.000 | 100.0% | 100.0% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | $0.1034 | 217.3s | completed:8 |
| `fam_dream_architect` | 8 | 0.941 | 100.0% | 100.0% | 100% | 100% | 100% | 100% | 63% | 94% | 85% | 100% | $0.2191 | 350.6s | budget_tokens:6, completed:2 |
| `freeform_subagents` | 8 | 0.749 | 62.5% | 25.0% | 88% | 85% | 88% | 88% | 56% | 44% | 40% | 88% | $0.0441 | 285.1s | completed:6, budget_time:2 |
| `prompt_matched_architect` | 8 | 0.986 | 100.0% | 100.0% | 100% | 100% | 100% | 100% | 100% | 94% | 93% | 100% | $0.2470 | 453.1s | budget_tokens:6, completed:2 |
| `single_agent` | 8 | 0.828 | 37.5% | 0.0% | 100% | 100% | 100% | 100% | 38% | 50% | 40% | 100% | $0.0121 | 56.8s | completed:8 |

### DreamArchitect Contrasts on v1-architect (Mean ArchQ)
| Contrast | n | Delta | 95% CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `fam_dream_architect` vs `single_agent` | 4 | +0.114 | [0.080, 0.147] | 0.1244 | 0.6219 |
| `fam_dream_architect` vs `freeform_subagents` | 4 | +0.192 | [0.037, 0.431] | 0.1244 | 0.6219 |
| `fam_dream_arch_opt` vs `single_agent` | 4 | +0.172 | [0.160, 0.197] | 0.1244 | 0.6219 |
| `fam_dream_arch_opt` vs `freeform_subagents` | 4 | +0.251 | [0.134, 0.460] | 0.1244 | 0.6219 |
| `fam_dream_arch_opt` vs Baseline `fam_dream_architect` | 4 | +0.059 | [0.013, 0.105] | 0.2532 | 0.6219 |

### DreamArchitect Contrasts on v1-architect (Binary pass@1)
| Contrast | n | Delta | 95% CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `fam_dream_architect` vs `single_agent` | 4 | +62.5 pp | [50.0, 87.5] pp | 0.1244 | 0.3732 |
| `fam_dream_arch_opt` vs `single_agent` | 4 | +62.5 pp | [50.0, 87.5] pp | 0.1244 | 0.3732 |
| `fam_dream_arch_opt` vs `freeform_subagents` | 4 | +37.5 pp | [12.5, 50.0] pp | 0.2479 | 0.3732 |

## Inner FAM Trace Diagnostics — Dream Runs
| Run / Arm | N | Avg Execs | 1st-Try Acc | Max Rep | Fanout | Terminations |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| rq1-dream-coding-deepseek: `fam_dream_developer` | 12 | 15.2 | 100.0% | 4.00 | 1.00 | completed:3, budget_tokens:9 |
| rq1-dream-coding-deepseek: `fam_dream_implementor` | 12 | 7.3 | 100.0% | 1.17 | 0.00 | completed:12 |
| rq1-dream-coding-inkling: `fam_dream_developer` | 12 | 7.2 | 100.0% | 1.00 | 0.00 | budget_time:10, budget_tokens:2 |
| rq1-dream-coding-inkling: `fam_dream_implementor` | 12 | 6.3 | 100.0% | 1.00 | 0.00 | completed:5, stalled_nudges_exhausted:1, budget_time:6 |
| rq2-dream-dev-opt-deepseek: `fam_dream_dev_opt` | 12 | 7.0 | 100.0% | 2.00 | 1.00 | completed:12 |
| rq2-dream-dev-opt-inkling: `fam_dream_dev_opt` | 12 | 6.2 | 100.0% | 1.75 | 0.75 | completed:7, stalled_nudges_exhausted:3, budget_time:2 |
| rq1-dream-architect-deepseek: `fam_dream_architect` | 8 | 15.4 | 100.0% | 6.00 | 1.88 | budget_tokens:6, completed:2 |
| rq2-dream-arch-opt-deepseek: `fam_dream_arch_opt` | 8 | 13.8 | 100.0% | 5.75 | 2.00 | completed:8 |
