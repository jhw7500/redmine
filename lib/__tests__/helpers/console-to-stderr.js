// Node 22와 24.20 전의 시험 실행기는 시험 결과를 자식의 stdout으로 받는다. 결과 바로 뒤에 한글로 시작하는 줄이 붙어
// 오면 그 글자를 다음 결과의 길이로 잘못 읽어, 모두 통과한 파일도 "Unable to deserialize cloned data"로 실패시킨다.
// 순서는 PC가 바쁠 때 달라진다. 그래서 시험 중의 console 출력은 stderr로 보낸다.
const { Console } = require("node:console");
globalThis.console = new Console(process.stderr, process.stderr);
