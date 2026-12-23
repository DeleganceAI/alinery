# GRAND SUMMARY — 736 TOTAL LIVE TRIALS | TOTAL SPEND: $42.6415 / $100.00

## CODING: Track A — RQ1 Coding (DeepSeek-V4.1-Flash, v2-hard-coding) (216 trials, $12.7821)
| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Tamper | Mean USD | Mean Tok | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fam_min2` | 36 | 100.0% | 100.0% | 100.0% | 2.8% | 0 | $0.0314 | 863884 | 160.4s |
| `fam_min3` | 36 | 97.2% | 91.7% | 98.6% | 2.8% | 0 | $0.0488 | 1314750 | 233.8s |
| `fam_spec` | 36 | 13.9% | 0.0% | 36.6% | 91.7% | 0 | $0.1596 | 3679096 | 577.6s |
| `freeform_subagents` | 36 | 94.4% | 83.3% | 95.8% | 8.3% | 0 | $0.0401 | 1239922 | 194.5s |
| `prompt_matched` | 36 | 100.0% | 100.0% | 100.0% | 2.8% | 0 | $0.0598 | 1654947 | 259.3s |
| `single_agent` | 36 | 97.2% | 91.7% | 97.2% | 2.8% | 0 | $0.0153 | 494833 | 78.5s |

## CODING: Track B — RQ1 Coding (Inkling-2-Mini, v2-hard-coding) (180 trials, $10.7172)
| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Tamper | Mean USD | Mean Tok | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fam_min2` | 36 | 66.7% | 33.3% | 71.3% | 33.3% | 0 | $0.0566 | 1230272 | 261.8s |
| `fam_min3` | 36 | 66.7% | 50.0% | 66.7% | 52.8% | 0 | $0.0795 | 1656334 | 359.9s |
| `freeform_subagents` | 36 | 69.4% | 58.3% | 72.2% | 30.6% | 0 | $0.0367 | 822452 | 165.9s |
| `prompt_matched` | 36 | 72.2% | 58.3% | 72.2% | 66.7% | 0 | $0.1010 | 2177484 | 418.2s |
| `single_agent` | 36 | 61.1% | 50.0% | 62.5% | 38.9% | 0 | $0.0240 | 586296 | 105.1s |

## SURVEY: Track C — RQ1 Survey (DeepSeek-V4.1-Flash, v1-survey) (80 trials, $5.2883)
| Arm | N | Mean Q | pass@1 | pass^k | Gold Rec | W23 Rec | Fact Cov | Prec | Halluc | Mean USD | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fam_academic_survey` | 16 | 0.570 | 0.0% | 0.0% | 75.0% | 100.0% | 50.0% | 10.3% | 0 | $0.0887 | 253.1s |
| `fam_lit_review` | 16 | 0.715 | 25.0% | 12.5% | 81.3% | 93.8% | 81.3% | 41.7% | 0 | $0.0441 | 236.4s |
| `freeform_subagents` | 16 | 0.614 | 0.0% | 0.0% | 75.0% | 100.0% | 73.8% | 10.6% | 0 | $0.0134 | 61.5s |
| `prompt_matched_survey` | 16 | 0.142 | 12.5% | 0.0% | 13.8% | 25.0% | 12.5% | 18.8% | 0 | $0.1754 | 427.5s |
| `single_agent` | 16 | 0.518 | 0.0% | 0.0% | 75.0% | 100.0% | 75.0% | 10.3% | 2 | $0.0089 | 45.5s |

## SURVEY: Track D — RQ2 Survey Held-Out Transfer (DeepSeek-V4.1-Flash, heldout-6) (36 trials, $1.1778)
| Arm | N | Mean Q | pass@1 | pass^k | Gold Rec | W23 Rec | Fact Cov | Prec | Halluc | Mean USD | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `survey_opt_joint` | 12 | 0.841 | 66.7% | 33.3% | 91.7% | 100.0% | 85.0% | 64.0% | 0 | $0.0243 | 96.2s |
| `survey_opt_joint_arm_d` | 12 | 0.819 | 58.3% | 33.3% | 91.7% | 100.0% | 78.3% | 62.4% | 0 | $0.0362 | 127.3s |
| `survey_opt_prompt` | 12 | 0.660 | 16.7% | 0.0% | 75.0% | 100.0% | 73.3% | 39.8% | 0 | $0.0376 | 140.2s |

## CODING: Track E — RQ2 Spec OOD Held-Out Transfer (DeepSeek-V4.1-Flash, heldout-6) (36 trials, $2.0103)
| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Tamper | Mean USD | Mean Tok | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `spec_opt_joint` | 12 | 100.0% | 100.0% | 100.0% | 0.0% | 0 | $0.0321 | 669895 | 133.6s |
| `spec_opt_joint_arm_d` | 12 | 100.0% | 100.0% | 100.0% | 0.0% | 0 | $0.0475 | 1011681 | 186.6s |
| `spec_opt_prompt` | 12 | 91.7% | 83.3% | 95.8% | 25.0% | 0 | $0.0879 | 1728399 | 354.6s |

## SURVEY: Track F — Cross-Model Survey & Zero-Shot Transfer (Inkling-2-Mini, v1-survey) (96 trials, $5.9447)
| Arm | N | Mean Q | pass@1 | pass^k | Gold Rec | W23 Rec | Fact Cov | Prec | Halluc | Mean USD | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fam_academic_survey` | 16 | 0.517 | 12.5% | 0.0% | 70.0% | 93.8% | 55.0% | 21.0% | 1 | $0.1075 | 344.3s |
| `fam_lit_review` | 16 | 0.448 | 25.0% | 0.0% | 50.0% | 68.8% | 46.3% | 40.0% | 0 | $0.0790 | 330.2s |
| `freeform_subagents` | 16 | 0.691 | 6.3% | 0.0% | 81.3% | 100.0% | 81.3% | 20.6% | 0 | $0.0160 | 66.0s |
| `prompt_matched_survey` | 16 | 0.057 | 6.3% | 0.0% | 6.3% | 31.3% | 6.3% | 3.5% | 0 | $0.1367 | 431.3s |
| `single_agent` | 16 | 0.526 | 6.3% | 0.0% | 75.0% | 100.0% | 75.0% | 17.8% | 2 | $0.0123 | 48.7s |
| `survey_opt_joint` | 16 | 0.849 | 87.5% | 75.0% | 91.3% | 95.8% | 85.0% | 73.3% | 0 | $0.0201 | 104.0s |

## CODING: Track G — RQ1 Adversarial Multi-Module Audit (DeepSeek-V4.1-Flash, v3-bug-hunt) (60 trials, $3.3316)
| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Tamper | Mean USD | Mean Tok | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fam_min2` | 12 | 100.0% | 100.0% | 100.0% | 8.3% | 0 | $0.0314 | 668388 | 134.5s |
| `fam_repo_audit` | 12 | 58.3% | 50.0% | 58.3% | 41.7% | 0 | $0.0991 | 1737590 | 280.9s |
| `freeform_subagents` | 12 | 100.0% | 100.0% | 100.0% | 8.3% | 0 | $0.0389 | 869739 | 175.0s |
| `prompt_matched_audit` | 12 | 100.0% | 100.0% | 100.0% | 0.0% | 0 | $0.0991 | 1860355 | 281.7s |
| `single_agent` | 12 | 100.0% | 100.0% | 100.0% | 0.0% | 0 | $0.0091 | 188813 | 43.1s |

## CODING: Track G2 — Trace-Repaired Worktree-Pinned Audit FAM (DeepSeek-V4.1-Flash, v3-bug-hunt) (12 trials, $1.0235)
| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Tamper | Mean USD | Mean Tok | Mean s |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fam_repo_audit_v2` | 12 | 100.0% | 100.0% | 100.0% | 0.0% | 0 | $0.0853 | 1370052 | 222.2s |

### RQ2 Held-Out Survey Transfer — Mean Quality Score Q (6 Unseen Questions)
| Contrast | Shared Tasks | Delta | 95% Bootstrap CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `survey_opt_joint` vs Baseline `fam_academic_survey` | 6 | +0.330 | [0.097, 0.627] | 0.0316 | 0.1896 |
| `survey_opt_prompt` vs Baseline `fam_academic_survey` | 6 | +0.149 | [0.033, 0.300] | 0.1261 | 0.5043 |
| `survey_opt_joint` vs `survey_opt_prompt` (Topology G-Op gain) | 6 | +0.181 | [-0.006, 0.515] | 0.2512 | 0.7535 |
| `survey_opt_joint` vs `survey_opt_joint_arm_d` (FAM Engine gain) | 6 | +0.022 | [-0.019, 0.081] | 0.7445 | 0.9949 |
| `survey_opt_joint` vs `fam_lit_review` | 6 | +0.170 | [-0.170, 0.561] | 0.4975 | 0.9949 |
| `survey_opt_joint` vs `single_agent` | 6 | +0.358 | [0.108, 0.667] | 0.0647 | 0.3235 |

### RQ2 Held-Out Survey Transfer — Strict Binary pass@1 (6 Unseen Questions)
| Contrast | Shared Tasks | Delta | 95% Bootstrap CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `survey_opt_joint` vs Baseline `fam_academic_survey` | 6 | +66.7 pp | [50.0, 83.3] pp | 0.0316 | 0.1264 |
| `survey_opt_joint` vs `survey_opt_prompt` (Topology G-Op gain) | 6 | +50.0 pp | [25.0, 75.0] pp | 0.0627 | 0.1881 |
| `survey_opt_joint` vs `survey_opt_joint_arm_d` (FAM Engine gain) | 6 | +8.3 pp | [0.0, 25.0] pp | 1.0000 | 1.0000 |
| `survey_opt_joint` vs `fam_lit_review` | 6 | +33.3 pp | [-8.3, 75.0] pp | 0.3777 | 0.7553 |

### RQ2 OOD Held-Out Spec Coding Transfer — Binary pass@1 (6 Unseen Tasks)
| Contrast | Shared Tasks | Delta | 95% Bootstrap CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `spec_opt_joint` vs Baseline `fam_spec` | 6 | +94.4 pp | [83.3, 100.0] pp | 0.0316 | 0.1264 |
| `spec_opt_prompt` vs Baseline `fam_spec` | 6 | +86.1 pp | [69.4, 100.0] pp | 0.0316 | 0.1264 |
| `spec_opt_joint` vs `spec_opt_joint_arm_d` | 6 | +0.0 pp | [0.0, 0.0] pp | 1.0000 | 1.0000 |
| `spec_opt_joint` vs `single_agent` | 6 | +5.6 pp | [0.0, 16.7] pp | 1.0000 | 1.0000 |

### Track F Cross-Model Survey (Inkling-2-Mini) — Mean Q
| Contrast | Shared Tasks | Delta | 95% Bootstrap CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `survey_opt_joint` (zero-shot) vs `fam_academic_survey` | 8 | +0.332 | [0.109, 0.575] | 0.0184 | 0.0736 |
| `survey_opt_joint` (zero-shot) vs `prompt_matched_survey` | 8 | +0.792 | [0.630, 0.927] | 0.0090 | 0.0450 |
| `survey_opt_joint` (zero-shot) vs `single_agent` | 8 | +0.323 | [0.116, 0.560] | 0.0308 | 0.0924 |
| `survey_opt_joint` (zero-shot) vs `freeform_subagents` | 8 | +0.158 | [0.008, 0.408] | 0.1082 | 0.1082 |
| `fam_lit_review` vs `prompt_matched_survey` | 8 | +0.391 | [0.166, 0.626] | 0.0308 | 0.0924 |

### Track G Adversarial Multi-Module Audit — Binary pass@1 (6/6 Bugs Fixed)
| Contrast | Shared Tasks | Delta | 95% Bootstrap CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `fam_repo_audit` vs `single_agent` | 6 | -41.7 pp | [-75.0, -8.3] pp | 0.2547 | 1.0000 |
| `fam_repo_audit` vs `freeform_subagents` | 6 | -41.7 pp | [-75.0, -8.3] pp | 0.2547 | 1.0000 |
| `fam_repo_audit` vs `prompt_matched_audit` | 6 | -41.7 pp | [-75.0, -8.3] pp | 0.2547 | 1.0000 |
| `fam_repo_audit` vs `fam_min2` | 6 | -41.7 pp | [-75.0, -8.3] pp | 0.2547 | 1.0000 |
| `fam_min2` vs `single_agent` | 6 | +0.0 pp | [0.0, 0.0] pp | 1.0000 | 1.0000 |

### Track G Adversarial Multi-Module Audit — Bugs Fixed Fraction (F2P)
| Contrast | Shared Tasks | Delta | 95% Bootstrap CI | Perm p | Holm p |
| :--- | ---: | ---: | :--- | ---: | ---: |
| `fam_repo_audit` vs `single_agent` | 6 | -41.7 pp | [-75.0, -8.3] pp | 0.2547 | 0.7640 |
| `fam_repo_audit` vs `freeform_subagents` | 6 | -41.7 pp | [-75.0, -8.3] pp | 0.2547 | 0.7640 |
| `fam_repo_audit` vs `prompt_matched_audit` | 6 | -41.7 pp | [-75.0, -8.3] pp | 0.2547 | 0.7640 |

### Inner FAM Trace Diagnostics — rq1-v2hard-deepseek-v41flash
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_min2` | 36 | 2.3 | 100.0% | 0.00 | 1.17 | 0.00 | completed:35, budget_time:1 |
| `fam_min3` | 36 | 3.3 | 100.0% | 0.00 | 1.17 | 0.00 | completed:35, budget_time:1 |
| `fam_spec` | 36 | 14.0 | 100.0% | 0.00 | 2.89 | 0.00 | budget_time:36 |

### Inner FAM Trace Diagnostics — rq1-v2hard-inkling-2-mini
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_min2` | 36 | 2.1 | 69.4% | 0.00 | 1.22 | 0.00 | stalled_failed_execution:1, completed:25, budget_time:2, stalled_nudges_exhausted:8 |
| `fam_min3` | 36 | 2.7 | 91.7% | 0.00 | 1.06 | 0.00 | completed:17, stalled_failed_execution:1, budget_time:9, budget_tokens:3, stalled_nudges_exhausted:6 |

### Inner FAM Trace Diagnostics — rq1-survey-deepseek-v41flash
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_academic_survey` | 16 | 24.2 | 100.0% | 0.00 | 16.38 | 1.69 | budget_executions:5, budget_step_repeats:5, completed:5, budget_time:1 |
| `fam_lit_review` | 16 | 19.6 | 100.0% | 0.00 | 15.63 | 1.44 | budget_step_repeats:10, completed:4, budget_executions:1, budget_time:1 |

### Inner FAM Trace Diagnostics — rq2-academic-survey-heldout
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `survey_opt_joint` | 12 | 8.0 | 100.0% | 0.00 | 3.67 | 1.33 | completed:12 |
| `survey_opt_prompt` | 12 | 9.6 | 100.0% | 0.00 | 3.08 | 1.67 | completed:12 |

### Inner FAM Trace Diagnostics — rq2-spec-heldout
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `spec_opt_joint` | 12 | 3.2 | 100.0% | 0.00 | 1.08 | 0.00 | completed:12 |
| `spec_opt_prompt` | 12 | 14.1 | 100.0% | 0.00 | 2.67 | 0.00 | completed:9, budget_time:1, budget_executions:2 |

### Inner FAM Trace Diagnostics — rq1-survey-inkling-2-mini
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_academic_survey` | 16 | 17.4 | 100.0% | 0.00 | 8.81 | 1.81 | completed:5, budget_step_repeats:3, budget_tokens:1, budget_time:7 |
| `fam_lit_review` | 16 | 12.4 | 100.0% | 0.00 | 8.25 | 1.13 | budget_time:5, budget_step_repeats:3, completed:6, budget_tokens:2 |
| `survey_opt_joint` | 16 | 7.3 | 100.0% | 0.00 | 3.00 | 1.06 | completed:16 |

### Inner FAM Trace Diagnostics — rq1-v3bughunt-deepseek-v41flash
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_min2` | 12 | 2.8 | 100.0% | 0.00 | 1.42 | 0.00 | completed:11, budget_time:1 |
| `fam_repo_audit` | 12 | 13.8 | 100.0% | 0.00 | 8.00 | 1.00 | completed:12 |

### Inner FAM Trace Diagnostics — rq2-repo-audit-worktree-fix
| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `fam_repo_audit_v2` | 12 | 13.0 | 100.0% | 0.00 | 8.00 | 1.00 | completed:12 |
