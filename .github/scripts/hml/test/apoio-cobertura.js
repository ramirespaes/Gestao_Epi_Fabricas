'use strict';

// Carregado com --require só no comando da suíte HML com cobertura (ci.yml). Sob --experimental-test-coverage o runner põe
// NODE_V8_COVERAGE no ambiente de cada processo de teste (o V8 já leu o diretório na partida), e o Node copia essa variável
// para o env de todo filho criado por spawn: os testes que conferem o ambiente exato dos filhos reprovariam. É o mesmo
// tratamento de backend/test/setup.js. Os filhos dos testes não coletam cobertura.
delete process.env.NODE_V8_COVERAGE;
