// webpack 로더: 파일을 실행하지 않고 원문 문자열로 가져온다.
// 쓰는 법: import("!!../../../rawLoader.cjs!./파일.js") — `!!` 는 기본 변환(SWC)을 거치지 않게 한다.
module.exports = (source) => `export default ${JSON.stringify(source)};`;
