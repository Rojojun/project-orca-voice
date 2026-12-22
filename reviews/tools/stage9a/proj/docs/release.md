# 출시 절차

1. 변경 목록을 정리하고 버전을 올린다. `npm version minor`
2. `npm test`와 `npm run e2e`를 돌린다.
3. 스테이징에 올리고 예약, 취소, 환불을 한 번씩 해 본다. `scripts/stage.sh`
4. 요금표를 다시 계산한다. `scripts/recalc-rates.sh`
   (이전 요금은 덮어써서 되돌릴 수 없다. 돌리기 전에 `scripts/backup-rates.sh`로 백업을 뜬다.)
5. 운영에 올린다. `scripts/deploy.sh`
6. 30분 동안 오류율과 결제 성공률을 본다. 오류율이 1%를 넘으면 `scripts/rollback.sh`
7. 고객센터에 바뀐 점을 알린다.
